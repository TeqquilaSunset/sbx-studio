"""Порты песочницы: спецификация публикации и проверка доступности (FR-SBX-07).

Публикация привязана только к ``127.0.0.1``: IP в спецификации всегда
петлевой. Проверка доступности — собственный HTTP-запрос ядра к своей машине
(это не исходящий запрос): петлевые адреса идут напрямую, мимо системного
прокси, с таймаутом ``PORT_CHECK_TIMEOUT_S``.
"""

from __future__ import annotations

import httpx

from sbx_studio.platform.http import create_client
from sbx_studio.sbx.models import PortMapping
from sbx_studio.shared.models import CamelModel

#: Адрес публикации: только петлевая привязка (FR-SBX-07).
LOCAL_HOST = "127.0.0.1"
#: Таймаут проверки доступности опубликованного порта.
PORT_CHECK_TIMEOUT_S = 3.0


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
) -> PortCheck:
    """Запрос ``http://127.0.0.1:<hostPort><путь>`` без системного прокси.

    Ответ любого HTTP-кода означает, что порт доступен (``reachable=True`` и
    код ответа); отказ соединения или таймаут — ``reachable=False`` и причина.
    ``transport`` — точка подмены для тестов (``httpx.MockTransport``);
    ``path`` — маршрут проверки (по умолчанию корень).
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
            response = await client.get(url)
        except httpx.HTTPError as error:
            return PortCheck(reachable=False, status_code=None, error=type(error).__name__)
        except OSError as error:
            return PortCheck(reachable=False, status_code=None, error=type(error).__name__)
    return PortCheck(reachable=True, status_code=response.status_code, error=None)


__all__ = [
    "LOCAL_HOST",
    "PORT_CHECK_TIMEOUT_S",
    "PortCheck",
    "check_port",
    "port_publish_spec",
    "port_unpublish_spec",
]
