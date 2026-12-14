"""HTTP-клиент ядра и загрузка ассетов (4.4, 4.13; FR-IMG-10, NFR-CMP-06, NFR-SEC-11).

Единая точка всех собственных сетевых запросов ядра: системный прокси
(`urllib.request.getproxies()` — переменные окружения и реестр Windows),
системное хранилище доверия (truststore — работает за корпоративным прокси
с подменой TLS), таймауты и сокрытие секретов в журналах запросов через
`SecretScrubber`. При импорте модуля никаких запросов не делается; исходящие
запросы допустимы только из перечня 4.13.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import time
from collections.abc import Callable, Mapping
from pathlib import Path
from types import SimpleNamespace
from urllib.request import getproxies

import httpx
import truststore

from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber

logger = logging.getLogger("sbx_studio.http")

# Таймауты собственного клиента: соединение и чтение по отдельности (4.4).
DEFAULT_TIMEOUT = httpx.Timeout(connect=10.0, read=30.0, write=30.0, pool=30.0)
DEFAULT_LIMITS = httpx.Limits(max_connections=10, max_keepalive_connections=5)
# FR-IMG-10: без записи дольше 15 с состояние считается «стоит».
STALL_TIMEOUT = 15.0
_CHUNK_SIZE = 64 * 1024
# Прогресс отдаётся не чаще этого интервала, с (события EV-asset.progress).
_PROGRESS_INTERVAL = 0.25


class DownloadProgress(CamelModel):
    """Прогресс загрузки ассета; `rate` — байт в секунду, `stalled` — «стоит»."""

    done: int = 0
    total: int | None = None
    rate: float | None = None
    stalled: bool = False


def proxy_mounts(proxies: Mapping[str, str | None]) -> dict[str, httpx.AsyncHTTPTransport]:
    """Монтирования httpx из словаря вида `urllib.request.getproxies()`.

    Ключи "http"/"https" дают прокси-транспорт для соответствующих схем;
    ключ "no" (список через запятую) даёт прямые монтирования для хостов:
    запись с ведущей точкой означает суффикс домена (".local" -> "*.local").
    Записи no_proxy с масками сетей httpx не понимает — они пропускаются.
    """
    mounts: dict[str, httpx.AsyncHTTPTransport] = {}
    for scheme in ("http", "https"):
        proxy_url = proxies.get(scheme)
        if proxy_url:
            mounts[f"{scheme}://"] = httpx.AsyncHTTPTransport(proxy=proxy_url)
    for host in _no_proxy_hosts(proxies.get("no")):
        pattern = f"*{host}" if host.startswith(".") else host
        mounts.setdefault(f"all://{pattern}", httpx.AsyncHTTPTransport())
    return mounts


def _no_proxy_hosts(no_value: str | None) -> list[str]:
    if not no_value:
        return []
    return [entry.strip() for entry in no_value.split(",") if entry.strip() and "/" not in entry]


def _scrubbing_hooks(scrubber: SecretScrubber | None) -> SimpleNamespace:
    """Хуки события httpx: адреса и заголовки проходят через SecretScrubber (NFR-SEC-07)."""

    def hide(text: str) -> str:
        return scrubber.hide(text) if scrubber is not None else text

    async def log_request(request: httpx.Request) -> None:
        headers = "; ".join(f"{name}: {value}" for name, value in request.headers.items())
        logger.debug(
            "http request %s %s | %s",
            request.method,
            hide(str(request.url)),
            hide(headers),
        )

    async def log_response(response: httpx.Response) -> None:
        logger.debug(
            "http response %s %s",
            response.status_code,
            hide(str(response.request.url)),
        )

    return SimpleNamespace(log_request=log_request, log_response=log_response)


def create_client(
    *,
    timeout: httpx.Timeout = DEFAULT_TIMEOUT,
    limits: httpx.Limits = DEFAULT_LIMITS,
    proxies: Mapping[str, str | None] | None = None,
    scrubber: SecretScrubber | None = None,
) -> httpx.AsyncClient:
    """Фабрика для всех собственных запросов ядра (стек 4.4).

    Прокси берутся из `urllib.request.getproxies()` (окружение плюс системный
    прокси Windows); `proxies` подменяет их в тестах. Доверие — системное
    хранилище (truststore), поэтому корпоративная подмена TLS не ломает запросы
    (NFR-CMP-06). `trust_env=False`: окружение уже учтено в getproxies().
    """
    if proxies is None:
        proxies = dict(getproxies_all())
    mounts = proxy_mounts(proxies)
    hooks = _scrubbing_hooks(scrubber)
    return httpx.AsyncClient(
        verify=truststore.SSLContext(),
        timeout=timeout,
        limits=limits,
        mounts=mounts or None,
        follow_redirects=True,
        trust_env=False,
        event_hooks={
            "request": [hooks.log_request],
            "response": [hooks.log_response],
        },
    )


def getproxies_all() -> dict[str, str]:
    """Системные прокси: окружение плюс реестр Windows (`getproxies()`)."""
    proxies = getproxies()
    return {key: value for key, value in proxies.items() if isinstance(value, str)}


class _ProgressTracker:
    """Счётчик прогресса: скорость между соседними событиями и состояние «стоит».

    «Качается» и «стоит» — различимые состояния (FR-IMG-10): простой дольше
    `stall_timeout` включает `stalled`, не обрывая загрузку; новые байты
    выключают его. Мониторинг идёт фоновой задачей; события отдаются не чаще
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

    def start(self, total_hint: int | None, offset: int) -> None:
        self.close()  # повторный старт (ретрай после 416) не должен копить мониторы
        self._done = offset
        self._total = total_hint + offset if total_hint is not None else None
        if self._callback is not None:
            self._watcher = asyncio.get_running_loop().create_task(self._watch())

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
) -> Path:
    """Потоковая загрузка ассета в файл с проверкой хеша (FR-IMG-10, 4.5.4).

    - прогресс: `done`, `total`, `rate` (байт/с) и различимые состояния
      «качается»/«стоит» (простой дольше `stall_timeout` включает `stalled`,
      не обрывая загрузку);
    - докачка: частичный файл `<цель>.part` продолжается запросом `Range`;
      если сервер не поддерживает диапазоны, загрузка начинается заново;
    - отмена: `asyncio`-отмена закрывает поток и сохраняет `.part` для докачки;
    - успех: хеш сверяется с `expected_digest`, `.part` атомарно переименовывается
      в `destination` (`os.replace`).
    Ошибки — `CodeError` с кодами `asset.download.failed` и `asset.hash.mismatch`.
    """
    part = destination.with_name(destination.name + ".part")
    tracker = _ProgressTracker(progress, stall_timeout)
    hasher = hashlib.new(algorithm)
    offset = 0
    if resume and part.exists():
        offset = part.stat().st_size
        _resume_hash(part, hasher)
    try:
        while True:
            headers = {"Range": f"bytes={offset}-"} if offset else None
            async with client.stream("GET", url, headers=headers) as response:
                if response.status_code == 416 and offset:
                    # Частичный файл длиннее, чем ресурс: начинаем заново.
                    offset = 0
                    hasher = hashlib.new(algorithm)
                    continue
                if offset and response.status_code == 200:
                    # Диапазоны не поддержаны: перезаписываем частичный файл.
                    offset = 0
                    hasher = hashlib.new(algorithm)
                if response.status_code != 206 and response.status_code != 200:
                    raise CodeError(
                        ErrorBody(
                            code="asset.download.failed",
                            technical=f"GET {url} failed with {response.status_code}",
                            params={"status": response.status_code, "url": url},
                        )
                    )
                total = response.headers.get("Content-Length")
                tracker.start(int(total) if total and total.isdigit() else None, offset)
                mode = "ab" if offset else "wb"
                with part.open(mode) as sink:
                    async for chunk in response.aiter_bytes(chunk_size):
                        sink.write(chunk)
                        hasher.update(chunk)
                        tracker.touch(len(chunk))
                break
    except asyncio.CancelledError:
        # Отмена: `.part` остаётся на месте для докачки при возобновлении.
        raise
    except httpx.RequestError as error:
        raise CodeError(
            ErrorBody(
                code="asset.download.failed",
                technical=f"GET {url} failed: {type(error).__name__}: {error}",
                params={"url": url, "reason": type(error).__name__},
            )
        ) from error
    finally:
        tracker.close()
    actual = hasher.hexdigest()
    if actual != expected_digest.lower():
        part.unlink(missing_ok=True)
        raise CodeError(
            ErrorBody(
                code="asset.hash.mismatch",
                technical=f"digest mismatch for {url}: expected {expected_digest}, got {actual}",
                params={"expected": expected_digest, "actual": actual, "algorithm": algorithm},
            )
        )
    tracker.finish()
    os.replace(part, destination)  # атомарная замена: цель появляется целиком
    return destination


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
    "create_client",
    "download_asset",
    "getproxies_all",
    "proxy_mounts",
]
