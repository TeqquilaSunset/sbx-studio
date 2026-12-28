"""Порты песочницы: спецификация публикации, занятость порта и проверка доступности (FR-SBX-07).

Публикация привязана только к ``127.0.0.1``: IP в спецификации всегда
петлевой. Проверка доступности — собственный HTTP-запрос ядра к своей машине
(это не исходящий запрос): петлевые адреса идут напрямую, мимо системного
прокси, с таймаутом ``PORT_CHECK_TIMEOUT_S``. Перед созданием песочницы порты
хоста проверяются простым TCP-соединением: занятый порт иначе заканчивается
ошибкой публикации без указания, кто его держит.
"""

from __future__ import annotations

import asyncio
import socket
from collections.abc import Mapping, Sequence

import httpx
from pydantic import JsonValue

from sbx_studio.platform.http import create_client
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import PortMapping
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody

#: Адрес публикации: только петлевая привязка (FR-SBX-07).
LOCAL_HOST = "127.0.0.1"
#: Таймаут проверки доступности опубликованного порта.
PORT_CHECK_TIMEOUT_S = 3.0
#: Таймаут проверки занятости порта хоста перед созданием песочницы.
PORT_BUSY_TIMEOUT_S = 1.0


class PortCheck(CamelModel):
    """Итог проверки доступности порта на хосте."""

    reachable: bool
    status_code: int | None = None
    error: str | None = None


def port_publish_spec(
    sandbox_port: int,
    host_port: int | None = None,
    protocol: str | None = None,
) -> str:
    """Спецификация ``[[IP:]HOST_PORT:]SANDBOX_PORT[/PROTOCOL]`` с привязкой к 127.0.0.1.

    Без порта хоста публикуется тот же номер, что у порта песочницы: так
    привязка остаётся петлевой, а не автоматически выбранной CLI.
    """
    host = sandbox_port if host_port is None else host_port
    spec = f"{LOCAL_HOST}:{host}:{sandbox_port}"
    if protocol:
        spec += f"/{protocol}"
    return spec


def port_unpublish_spec(mapping: PortMapping) -> str:
    """Спецификация отмены публикации по записи ``port ls`` (протокол — если не TCP)."""
    host_ip = mapping.host_ip or LOCAL_HOST
    spec = f"{host_ip}:{mapping.host_port}:{mapping.sandbox_port}"
    protocol = mapping.protocol.lower()
    # Без протокола CLI снимает и tcp, и tcp4; для UDP протокол нужно назвать.
    if protocol.startswith("udp"):
        spec += f"/{protocol}"
    return spec


async def check_port(
    host_port: int,
    *,
    timeout: float = PORT_CHECK_TIMEOUT_S,
    transport: httpx.AsyncBaseTransport | None = None,
    path: str = "/",
    headers: Mapping[str, str] | None = None,
) -> PortCheck:
    """Запрос ``http://127.0.0.1:<hostPort><путь>`` без системного прокси.

    Ответ любого HTTP-кода означает, что порт доступен (``reachable=True`` и
    код ответа); отказ соединения или таймаут — ``reachable=False`` и причина.
    ``transport`` — точка подмены для тестов (``httpx.MockTransport``);
    ``path`` — маршрут проверки (по умолчанию корень), ``headers`` — заголовки
    запроса (например, авторизация при проверке пароля).
    """
    suffix = path if path.startswith("/") else f"/{path}"
    url = f"http://{LOCAL_HOST}:{host_port}{suffix}"
    if transport is not None:
        client = httpx.AsyncClient(
            transport=transport,
            timeout=httpx.Timeout(timeout),
            follow_redirects=True,
            trust_env=False,
        )
    else:
        client = create_client(timeout=httpx.Timeout(timeout))
    async with client:
        try:
            response = await client.get(url, headers=headers)
        except httpx.HTTPError as error:
            return PortCheck(reachable=False, status_code=None, error=type(error).__name__)
        except OSError as error:
            return PortCheck(reachable=False, status_code=None, error=type(error).__name__)
    return PortCheck(reachable=True, status_code=response.status_code, error=None)


def host_port_of(spec: str) -> int | None:
    """Порт хоста из спецификации публикации ``[IP:]HOST:SANDBOX[/PROTOCOL]``.

    Формы ``127.0.0.1:14196:4096``, ``14196:4096`` и один номер (публикуется
    на тот же порт хоста); протокол после ``/`` отбрасывается.
    """
    body = spec.split("/", 1)[0]
    parts = body.rsplit(":", 2)
    candidate = parts[1] if len(parts) == 3 else parts[0]
    return int(candidate) if candidate.isdigit() else None


def port_in_use(
    host_port: int, *, host: str = LOCAL_HOST, timeout: float = PORT_BUSY_TIMEOUT_S
) -> bool:
    """Слушает ли кто-нибудь порт на этой машине: простое TCP-соединение, не HTTP."""
    try:
        with socket.create_connection((host, host_port), timeout=timeout):
            return True
    except OSError:
        return False


async def published_port_owner(
    client: SbxApi, host_port: int, *, exclude: str | None = None
) -> str | None:
    """Работающая песочница, публикующая порт хоста; ``None`` — такой не найдена.

    Читает порты только работающих песочниц, кроме ``exclude`` (своей): чтение
    портов остановленной песочницы могло бы её поднять.
    """
    return await asyncio.to_thread(published_port_owner_sync, client, host_port, exclude=exclude)


def published_port_owner_sync(
    client: SbxApi, host_port: int, *, exclude: str | None = None
) -> str | None:
    """Синхронная версия поиска держащей порт песочницы для вызова из потока маршрута."""
    try:
        summaries = client.list_sandboxes()
    except CodeError:
        return None
    for summary in summaries:
        if summary.name == exclude or summary.status != "running":
            continue
        try:
            mappings = client.list_ports(summary.name)
        except CodeError:
            continue
        if any(item.host_port == host_port for item in mappings):
            return summary.name
    return None


async def first_busy_port(
    client: SbxApi, specs: Sequence[str], *, exclude: str | None = None
) -> tuple[int, str | None] | None:
    """Первый занятый порт хоста из спецификаций публикации и держащая его песочница."""
    for spec in specs:
        host_port = host_port_of(spec)
        if host_port is None:
            continue
        if not await asyncio.to_thread(port_in_use, host_port):
            continue
        return host_port, await published_port_owner(client, host_port, exclude=exclude)
    return None


#: Фразы CLI о занятом порте хоста (Docker и клиент разных версий).
_PORT_BUSY_MARKERS = (
    "port is already allocated",
    "address already in use",
    "port is already in use",
    "already in use",
    "bind",
)


def is_port_busy_error(error: CodeError) -> bool:
    """Похожа ли ошибка публикации порта на «порт хоста уже занят» (по тексту CLI)."""
    raw = getattr(error, "raw", "")
    parts = [raw if isinstance(raw, str) else "", error.body.output, error.body.technical]
    text = " ".join(part for part in parts if part).lower()
    return any(marker in text for marker in _PORT_BUSY_MARKERS)


def port_busy_error(code: str, hint: str, port: int, owner: str | None) -> CodeError:
    """Кодированная ошибка занятого порта хоста; песочница — параметром, если найдена.

    Среди песочниц слушающий порт не найден (другая программа) — код с
    суффиксом ``_unknown``, подсказка та же.
    """
    params: dict[str, JsonValue] = {"port": port}
    technical = f"host port {port} is already in use on this machine"
    if owner is None:
        return CodeError(
            ErrorBody(code=f"{code}_unknown", params=params, hints=[hint], technical=technical)
        )
    return CodeError(
        ErrorBody(
            code=code,
            params={**params, "sandbox": owner},
            hints=[hint],
            technical=f"host port {port} is already published by sandbox {owner}",
        )
    )


__all__ = [
    "LOCAL_HOST",
    "PORT_BUSY_TIMEOUT_S",
    "PORT_CHECK_TIMEOUT_S",
    "PortCheck",
    "check_port",
    "first_busy_port",
    "host_port_of",
    "is_port_busy_error",
    "port_busy_error",
    "port_in_use",
    "port_publish_spec",
    "port_unpublish_spec",
    "published_port_owner",
    "published_port_owner_sync",
]
