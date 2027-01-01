"""HTTP-клиент ядра и загрузка ассетов (4.4, 4.13; FR-IMG-10, NFR-CMP-06, NFR-SEC-11).

Единая точка всех собственных сетевых запросов ядра: системный прокси
(`urllib.request.getproxies()` — переменные окружения и реестр Windows) с
правилами обхода (`proxy_bypass()` — `no_proxy` и список исключений Windows,
включая `<local>`) и списком обхода из настроек приложения `proxyBypass`
(`configure_proxy_bypass`, T-3.14.17), системное хранилище доверия (truststore —
работает за корпоративным прокси с подменой TLS), таймауты и сокрытие секретов
в журналах запросов через `SecretScrubber`. При импорте модуля никаких
запросов не делается; исходящие запросы допустимы только из перечня 4.13.
"""

from __future__ import annotations

import asyncio
import fnmatch
import hashlib
import ipaddress
import logging
import os
import re
import ssl
import time
from collections.abc import Callable, Iterable, Mapping, Sequence
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from urllib.request import getproxies, proxy_bypass

import httpx
import truststore

from sbx_studio import __version__
from sbx_studio.shared.models import DownloadProgress
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Params

logger = logging.getLogger("sbx_studio.http")

# Таймауты собственного клиента: соединение и чтение по отдельности (4.4).
DEFAULT_TIMEOUT = httpx.Timeout(connect=10.0, read=30.0, write=30.0, pool=30.0)
DEFAULT_LIMITS = httpx.Limits(max_connections=10, max_keepalive_connections=5)
# FR-IMG-10: без записи дольше 15 с состояние считается «стоит».
STALL_TIMEOUT = 15.0
_CHUNK_SIZE = 64 * 1024
# Прогресс отдаётся не чаще этого интервала, с (события EV-asset.progress).
_PROGRESS_INTERVAL = 0.25
# Атомарная замена цели: на Windows её может держать антивирус или индексатор.
_REPLACE_ATTEMPTS = 6
_REPLACE_DELAY = 1.0
# Обрыв соединения и временные ответы прокси: попыток всего, паузы перед второй и третьей
# (скачанное не пропадает — продолжение идёт с `.part`).
DOWNLOAD_ATTEMPTS = 3
RETRY_DELAYS: tuple[float, ...] = (0.5, 2.0)
#: Ответы, которые стоят повтора: перегрузка, шлюзы, лимиты.
_TRANSIENT_STATUS = frozenset({408, 429, 500, 502, 503, 504})
_USER_AGENT = f"sbx-studio/{__version__}"

# Адреса обхода прокси из настроек приложения (`proxyBypass`, 5.4, T-3.14.17):
# действуют для всех клиентов, созданных `create_client`. Меняется из
# композиции при старте и на успешное обновление настроек (`app/proxy_settings.py`).
_proxy_bypass_entries: tuple[str, ...] = ()


def configure_proxy_bypass(entries: Iterable[str] | None) -> None:
    """Задаёт список адресов, которые идут мимо прокси для всех клиентов ядра.

    Объединяется с правилами обхода ОС (`proxy_bypass()` / `no_proxy`): адрес
    идёт напрямую, если его исключает любое из правил. Пустой список —
    прежнее поведение (только правила ОС).
    """
    global _proxy_bypass_entries
    _proxy_bypass_entries = tuple(entry.strip() for entry in entries or () if entry.strip())


def proxy_bypass_entries() -> tuple[str, ...]:
    """Текущий список обхода прокси из настроек приложения (для проверок)."""
    return _proxy_bypass_entries


def _combine_bypass(
    base: Callable[[str], bool] | None, entries: Sequence[str]
) -> Callable[[str], bool] | None:
    """Итоговое правило обхода: системное ИЛИ список настроек приложения."""
    cleaned = tuple(entry.strip() for entry in entries if entry.strip())
    if not cleaned:
        return base
    list_bypass = partial(bypass_from_list, no_value=",".join(cleaned))
    if base is None:
        return list_bypass

    def bypass(host: str) -> bool:
        return base(host) or list_bypass(host)

    return bypass


def getproxies_all() -> dict[str, str]:
    """Системные прокси: окружение плюс реестр Windows (`getproxies()`)."""
    proxies = getproxies()
    return {key: value for key, value in proxies.items() if isinstance(value, str)}


def proxy_urls(proxies: Mapping[str, str | None]) -> dict[str, str]:
    """Адреса прокси по схеме запроса; SOCKS не поддерживается и пропускается."""
    urls: dict[str, str] = {}
    for scheme in ("all", "http", "https"):
        url = proxies.get(scheme)
        if not url:
            continue
        if url.partition("://")[0].startswith("socks"):
            logger.warning("SOCKS proxy is not supported, connecting directly: %s", scheme)
            continue
        if "://" not in url:  # как у urllib: адрес без схемы — HTTP-прокси
            url = f"http://{url}"
        urls[scheme] = url
    return urls


def is_loopback(host: str) -> bool:
    """Петлевой адрес или `localhost` — всегда напрямую, независимо от правил ОС."""
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host.strip("[]")).is_loopback
    except ValueError:
        return False


def bypass_from_list(host: str, no_value: str | None) -> bool:
    """Обходить ли прокси для хоста по списку исключений (`no_proxy`).

    Разделители — запятая или точка с запятой. Записи: `<local>` (имя без точки),
    маски с `*` и `?`, сеть с маской (`10.0.0.0/8`), ведущая точка — суффикс
    домена (`.corp.local`); порт в записи не учитывается. Имя хоста в адрес
    не разрешается — сопоставляются только записи с именами и сетями.
    """
    if not no_value or not host:
        return False
    target = host.lower()
    try:
        address: ipaddress.IPv4Address | ipaddress.IPv6Address | None = ipaddress.ip_address(target)
    except ValueError:
        address = None
    for raw in re.split(r"[;,]", no_value):
        entry = raw.strip().lower()
        if not entry:
            continue
        if entry == "<local>":
            if "." not in target:
                return True
            continue
        if "://" in entry:
            entry = entry.partition("://")[2]
        if entry.count(":") == 1:  # host:port
            entry = entry.partition(":")[0]
        elif entry.startswith("["):  # [v6]:port
            entry = entry.partition("]")[0].lstrip("[")
        if entry.startswith("*."):  # поддомены вместе с самим доменом — как ведущая точка
            entry = entry[1:]
        if "/" in entry:
            if address is not None and _in_network(address, entry):
                return True
        elif any(char in entry for char in "*?["):
            if fnmatch.fnmatchcase(target, entry):
                return True
        elif entry.startswith("."):
            if target.endswith(entry) or target == entry[1:]:
                return True
        elif target == entry:
            return True
    return False


def _in_network(address: ipaddress.IPv4Address | ipaddress.IPv6Address, cidr: str) -> bool:
    try:
        network = ipaddress.ip_network(cidr, strict=False)
    except ValueError:
        return False
    if network.version != address.version:
        return False
    return int(network.network_address) <= int(address) <= int(network.broadcast_address)


class ProxyRoutingTransport(httpx.AsyncBaseTransport):
    """Маршрутизация запросов: через прокси по схеме или напрямую по правилу обхода.

    Решение принимается по хосту запроса до соединения; петлевые адреса всегда
    идут напрямую. Правило обхода выполняется в потоке: чтение реестра и
    разрешение имён могут блокировать. Контекст доверия общий для всех
    транспортов — иначе за прокси проверка сертификата пойдёт мимо системы.
    """

    def __init__(
        self,
        proxies: Mapping[str, str],
        bypass: Callable[[str], bool] | None = None,
        *,
        limits: httpx.Limits = DEFAULT_LIMITS,
        verify: ssl.SSLContext,
        transport_factory: Callable[..., httpx.AsyncBaseTransport] = httpx.AsyncHTTPTransport,
    ) -> None:
        self._bypass = bypass
        self._direct = transport_factory(limits=limits, verify=verify)
        self._proxied = {
            scheme: transport_factory(limits=limits, verify=verify, proxy=url)
            for scheme, url in proxies.items()
        }

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        host = request.url.host
        transport: httpx.AsyncBaseTransport = (
            self._proxied.get(request.url.scheme) or self._proxied.get("all") or self._direct
        )
        use_proxy = transport is not self._direct and not is_loopback(host)
        if use_proxy and self._bypass is not None:
            use_proxy = not await asyncio.to_thread(self._bypass, host)
        if not use_proxy:
            transport = self._direct
        return await transport.handle_async_request(request)

    async def aclose(self) -> None:
        await self._direct.aclose()
        for transport in self._proxied.values():
            await transport.aclose()


def _scrubbing_hooks(scrubber: SecretScrubber | None) -> SimpleNamespace:
    """Хуки события httpx: адреса проходят через SecretScrubber (NFR-SEC-07).

    Без переданного фильтра создаётся свой: сокрытие не должно отключаться
    тем, что фильтр забыли передать.
    """
    active = scrubber if scrubber is not None else SecretScrubber()

    def hide(text: str) -> str:
        return active.hide(text)

    async def log_request(request: httpx.Request) -> None:
        # Значения заголовков не журналируются вовсе: ключ может приехать в любом из них.
        logger.debug(
            "http request %s %s | headers: %s",
            request.method,
            hide(str(request.url)),
            ", ".join(sorted(request.headers.keys())),
        )

    async def log_response(response: httpx.Response) -> None:
        logger.debug(
            "http response %s %s",
            response.status_code,
            hide(str(response.request.url)),
        )

    return SimpleNamespace(log_request=log_request, log_response=log_response)


def trust_context(ca_file: Path | None = None) -> ssl.SSLContext:
    """Контекст доверия: системное хранилище (truststore) и необязательный CA.

    Дополнительный сертификат удостоверяющего центра (`ca_file` — PEM из
    `certs/` библиотеки хранилища, FR-REG-10) добавляется поверх системного
    доверия через `load_verify_locations`: на Windows truststore сначала
    проверяет системное хранилище, затем пользовательские CA, на OpenSSL оба
    набора лежат в одном хранилище контекста. Системное доверие не теряется.
    """
    context = truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    if ca_file is not None:
        context.load_verify_locations(cafile=str(ca_file))
    return context


def create_client(
    *,
    timeout: httpx.Timeout = DEFAULT_TIMEOUT,
    limits: httpx.Limits = DEFAULT_LIMITS,
    proxies: Mapping[str, str | None] | None = None,
    scrubber: SecretScrubber | None = None,
    ca_file: Path | None = None,
    bypass_entries: Sequence[str] | None = None,
) -> httpx.AsyncClient:
    """Фабрика для всех собственных запросов ядра (стек 4.4).

    Прокси берутся из `urllib.request.getproxies()` (окружение плюс системный
    прокси Windows), правила обхода — из `proxy_bypass()` (`no_proxy`, список
    исключений Windows) и списка настроек приложения `proxyBypass`
    (`configure_proxy_bypass`, T-3.14.17); адрес идёт напрямую, если его
    исключает любое из правил. `proxies` подменяет прокси в тестах (ключ "no" —
    список обхода), `bypass_entries` — список настроек (по умолчанию текущий).
    Доверие — системное хранилище (truststore) с проверкой имени, поэтому
    корпоративная подмена TLS не ломает запросы (NFR-CMP-06). `ca_file` —
    дополнительный PEM сертификата центра сертификации хранилища (FR-REG-10)
    поверх системного доверия. `trust_env=False`: окружение уже учтено в
    getproxies().
    """
    entries = _proxy_bypass_entries if bypass_entries is None else bypass_entries
    if proxies is None:
        proxies = dict(getproxies_all())
        bypass = _combine_bypass(proxy_bypass, entries)
    else:
        no_value = proxies.get("no")
        base = None if no_value is None else partial(bypass_from_list, no_value=no_value)
        bypass = _combine_bypass(base, entries)
    urls = proxy_urls(proxies)
    context = trust_context(ca_file)
    transport = ProxyRoutingTransport(urls, bypass, limits=limits, verify=context) if urls else None
    hooks = _scrubbing_hooks(scrubber)
    return httpx.AsyncClient(
        verify=context,
        timeout=timeout,
        limits=limits,
        transport=transport,
        headers={"User-Agent": _USER_AGENT},
        follow_redirects=True,
        trust_env=False,
        event_hooks={
            "request": [hooks.log_request],
            "response": [hooks.log_response],
        },
    )


class _ProgressTracker:
    """Счётчик прогресса: скорость между соседними событиями и состояние «стоит».

    «Качается» и «стоит» — различимые состояния (FR-IMG-10): простой дольше
    `stall_timeout` включает `stalled`, не обрывая загрузку; новые байты
    выключают его. Мониторинг идёт фоновой задачей с момента запроса (простой
    возможен ещё до ответа сервера); события отдаются не чаще
    `_PROGRESS_INTERVAL`, скорость считается между соседними отдачами.
    """

    def __init__(
        self,
        callback: Callable[[DownloadProgress], None] | None,
        stall_timeout: float,
    ) -> None:
        self._callback = callback
        self._stall_timeout = stall_timeout
        self._last_emit = 0.0
        self._last_emit_point: tuple[float, int] | None = None
        self._last_change = time.monotonic()
        self._done = 0
        self._total: int | None = None
        self._stalled = False
        self._watcher: asyncio.Task[None] | None = None

    def start(self, offset: int) -> None:
        """Новый отсчёт (начало загрузки, перезапуск после 416 или после сбоя хеша)."""
        self.close()  # повторный старт не должен копить мониторы
        self._done = offset
        self._total = None
        self._stalled = False
        self._last_change = time.monotonic()
        if self._callback is not None:
            self._watcher = asyncio.get_running_loop().create_task(self._watch())

    def set_total(self, total: int | None) -> None:
        self._total = total

    def touch(self, nbytes: int) -> None:
        """Новые байты записаны; при выходе из «стоит» событие отдаётся сразу."""
        self._done += nbytes
        self._last_change = time.monotonic()
        if self._stalled:
            self._stalled = False
            self._emit()
        elif time.monotonic() - self._last_emit >= _PROGRESS_INTERVAL:
            self._emit()

    def close(self) -> None:
        if self._watcher is not None:
            self._watcher.cancel()
            self._watcher = None

    def finish(self) -> None:
        """Финальное событие: не «стоит», полный счётчик."""
        self._stalled = False
        self._emit()

    def _emit(self) -> None:
        now = time.monotonic()
        rate: float | None = None
        if self._last_emit_point is not None:
            span = now - self._last_emit_point[0]
            if span > 0:
                rate = (self._done - self._last_emit_point[1]) / span
        self._last_emit = now
        self._last_emit_point = (now, self._done)
        if self._callback is not None:
            self._callback(
                DownloadProgress(
                    done=self._done,
                    total=self._total,
                    rate=rate,
                    stalled=self._stalled,
                )
            )

    async def _watch(self) -> None:
        """Фоновый монитор простоя: сигнал «стоит» без обрыва загрузки."""
        while True:
            await asyncio.sleep(min(0.5, self._stall_timeout / 4))
            idle = time.monotonic() - self._last_change
            if idle > self._stall_timeout and not self._stalled:
                self._stalled = True
                self._emit()


async def _replace_file(source: Path, destination: Path) -> None:
    """Атомарная замена с повтором: цель на Windows может быть занята на время."""
    for attempt in range(_REPLACE_ATTEMPTS):
        try:
            os.replace(source, destination)
            return
        except PermissionError:
            if attempt == _REPLACE_ATTEMPTS - 1:
                raise
            await asyncio.sleep(_REPLACE_DELAY)


async def download_asset(
    client: httpx.AsyncClient,
    url: str,
    destination: Path,
    *,
    expected_digest: str,
    algorithm: str = "sha256",
    progress: Callable[[DownloadProgress], None] | None = None,
    stall_timeout: float = STALL_TIMEOUT,
    resume: bool = True,
    chunk_size: int = _CHUNK_SIZE,
    attempts: int = DOWNLOAD_ATTEMPTS,
    retry_delays: tuple[float, ...] = RETRY_DELAYS,
) -> Path:
    """Потоковая загрузка ассета в файл с проверкой хеша (FR-IMG-10, 4.5.4).

    - прогресс: `done`, `total`, `rate` (байт/с) и различимые состояния
      «качается»/«стоит» (простой дольше `stall_timeout` включает `stalled`,
      не обрывая загрузку);
    - докачка: частичный файл `<цель>.part` продолжается запросом `Range`;
      если сервер не поддерживает диапазоны, загрузка начинается заново;
      если после докачки хеш не сошёлся (ресурс изменили), загрузка один раз
      повторяется с нуля;
    - повторы: обрыв соединения и временные ответы (408, 429, 5xx) повторяются
      до `attempts` раз с паузами `retry_delays`; каждый повтор продолжается
      с `.part` — скачанное не пропадает (на настоящей сборке обрыв случился
      на 206-й секунде, повтор докачал остаток);
    - отмена: `asyncio`-отмена закрывает поток и сохраняет `.part` для докачки;
    - успех: хеш сверяется с `expected_digest`, `.part` атомарно переименовывается
      в `destination` (`os.replace`).
    Ошибки — `CodeError` с кодами `asset.download.failed` и `asset.hash.mismatch`.
    """
    part = destination.with_name(destination.name + ".part")
    tracker = _ProgressTracker(progress, stall_timeout)
    expected = expected_digest.strip().lower()
    total_attempts = max(1, attempts)
    retries_left = total_attempts - 1
    restarts_left = 1  # после докачки хеш не сошлся: один перезапуск с нуля
    first = True
    from_scratch = False  # следующий проход обязан начаться с нуля
    while True:
        offset = 0
        hasher = hashlib.new(algorithm)
        # Повтор внутри одного вызова всегда продолжает своё, только что скачанное;
        # читать чужий `.part` с самого начала можно только при resume=True.
        may_resume = (resume or not first) and not from_scratch
        if may_resume and part.exists():
            offset = part.stat().st_size
            _resume_hash(part, hasher)
        first = False
        from_scratch = False
        resumed = offset > 0
        tracker.start(offset)
        try:
            while True:
                headers = {"Range": f"bytes={offset}-"} if offset else None
                async with client.stream("GET", url, headers=headers) as response:
                    if response.status_code == 416 and offset:
                        # Частичный файл длиннее, чем ресурс: начинаем заново.
                        offset = 0
                        hasher = hashlib.new(algorithm)
                        tracker.start(0)
                        continue
                    if offset and response.status_code == 200:
                        # Диапазоны не поддержаны: перезаписываем частичный файл.
                        offset = 0
                    elif offset and not _range_starts_at(response, offset):
                        # Сервер отдал не тот диапазон: начинать заново, а не пришивать чужие байты.
                        offset = 0
                    if offset == 0 and resumed:
                        hasher = hashlib.new(algorithm)
                        tracker.start(0)
                    if response.status_code != 206 and response.status_code != 200:
                        raise _HttpStatus(response.status_code)
                    total = response.headers.get("Content-Length")
                    tracker.set_total(int(total) + offset if total and total.isdigit() else None)
                    mode = "ab" if offset else "wb"
                    with part.open(mode) as sink:
                        async for chunk in response.aiter_bytes(chunk_size):
                            sink.write(chunk)
                            hasher.update(chunk)
                            tracker.touch(len(chunk))
                        # Данные должны дойти до диска до переименования цели.
                        sink.flush()
                        await asyncio.to_thread(os.fsync, sink.fileno())
                    break
        except asyncio.CancelledError:
            # Отмена: `.part` остаётся на месте для докачки при возобновлении.
            raise
        except (httpx.RequestError, _HttpStatus) as error:
            status = error.status if isinstance(error, _HttpStatus) else None
            reason = None if status is not None else type(error).__name__
            # Постоянный ответ (404, 403) повторять бессмысленно.
            permanent = status is not None and status not in _TRANSIENT_STATUS
            if permanent or retries_left <= 0:
                params: Params = {"url": url}
                technical = f"GET {url} failed with {status}"
                if status is not None:
                    params["status"] = status
                if reason is not None:
                    params["reason"] = reason
                    technical = f"GET {url} failed: {reason}: {error}"
                if not permanent:
                    params["attempts"] = total_attempts
                raise CodeError(
                    ErrorBody(code="asset.download.failed", technical=technical, params=params)
                ) from error
            # Скачанное не пропадает: следующая попытка продолжит с `.part`.
            delay = retry_delays[min(len(retry_delays) - 1 - retries_left, len(retry_delays) - 1)]
            retries_left -= 1
            await asyncio.sleep(delay)
            continue
        finally:
            tracker.close()
        actual = hasher.hexdigest()
        if actual == expected:
            break
        part.unlink(missing_ok=True)
        if not resumed or restarts_left <= 0:
            raise CodeError(
                ErrorBody(
                    code="asset.hash.mismatch",
                    technical=(
                        f"digest mismatch for {url}: expected {expected_digest}, got {actual}"
                    ),
                    params={"expected": expected_digest, "actual": actual, "algorithm": algorithm},
                )
            )
        # Ресурс изменили после начала загрузки: повторить с нуля.
        restarts_left -= 1
        from_scratch = True
    tracker.finish()
    await _replace_file(part, destination)  # атомарная замена: цель появляется целиком
    return destination


class _HttpStatus(Exception):
    """Ответ сервера вне 200/206: временный (5xx) повторяется, постоянный — ошибка."""

    def __init__(self, status: int) -> None:
        super().__init__(f"HTTP {status}")
        self.status = status


def _range_starts_at(response: httpx.Response, offset: int) -> bool:
    """Ответ 206 продолжает частичный файл с нужной позиции (сверка по Content-Range)."""
    value = response.headers.get("Content-Range")
    if value is None:
        return True  # заголовка нет — доверяем запросу; хеш всё равно проверит целое
    try:
        return int(value.removeprefix("bytes").partition("-")[0].strip()) == offset
    except ValueError:
        return False


def _resume_hash(part: Path, hasher: hashlib._Hash) -> None:
    """Дополняет хеш байтами уже скачанной части — докачка проверяется как целое."""
    with part.open("rb") as handle:
        while chunk := handle.read(_CHUNK_SIZE):
            hasher.update(chunk)


__all__ = [
    "DEFAULT_LIMITS",
    "DEFAULT_TIMEOUT",
    "STALL_TIMEOUT",
    "DownloadProgress",
    "ProxyRoutingTransport",
    "bypass_from_list",
    "configure_proxy_bypass",
    "create_client",
    "download_asset",
    "getproxies_all",
    "is_loopback",
    "proxy_bypass_entries",
    "proxy_urls",
    "trust_context",
]
