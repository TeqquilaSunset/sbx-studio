"""Общая конфигурация тестов ядра."""

from __future__ import annotations

import ipaddress
import socket
from collections.abc import Callable
from typing import Any

import pytest

from sbx_studio.sandboxes import ports as sandbox_ports


class OutboundNetworkBlocked(OSError):
    """Попытка соединения не с петлевым адресом в автотестах (NFR-PRV-01)."""

    def __init__(self, address: object) -> None:
        self.address = address
        super().__init__(f"outbound network is blocked in tests: {address!r}")


def _is_loopback_host(host: object) -> bool:
    """localhost, петлевой IPv4/IPv6 или IPv4-mapped петлевой адрес."""
    if isinstance(host, bytes):
        host = host.decode("ascii", "ignore")
    if not isinstance(host, str):
        return False
    name = host.strip().lower().rstrip(".")
    if name == "localhost":
        return True
    if name.startswith("[") and name.endswith("]"):
        name = name[1:-1]
    name = name.split("%", 1)[0]
    try:
        address = ipaddress.ip_address(name)
    except ValueError:
        return False
    if address.is_loopback:
        return True
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        return address.ipv4_mapped.is_loopback
    return False


def _check_address(address: object) -> None:
    """Пропускает петлевые соединения и строковые пути (AF_UNIX), прочие запрещает."""
    if isinstance(address, (str, bytes)):
        return
    host = address[0] if isinstance(address, tuple) and address else address
    if not _is_loopback_host(host):
        raise OutboundNetworkBlocked(address)


@pytest.fixture(autouse=True)
def _no_real_port_probes(monkeypatch: pytest.MonkeyPatch) -> None:
    """Проверка занятости порта хоста не ходит в сеть: что занято, задают сами тесты.

    Иначе исход теста зависел бы от того, что слушает порты на машине
    разработчика (например, работающая песочница на 4096).
    """
    monkeypatch.setattr(sandbox_ports, "port_in_use", lambda *args, **kwargs: False)


@pytest.fixture(autouse=True)
def _block_outbound_network(monkeypatch: pytest.MonkeyPatch) -> None:
    """NFR-PRV-01: реальные исходящие соединения в тестах запрещены.

    Петлевые адреса (127.0.0.1, ::1, localhost) проходят: на них работают
    тестовые ядра и веб-серверы. Любое другое соединение поднимает ошибку с
    адресом до системного вызова.
    """
    real_connect = socket.socket.connect
    real_connect_ex = socket.socket.connect_ex
    real_create_connection: Callable[..., socket.socket] = socket.create_connection

    def guarded_connect(self: socket.socket, address: Any) -> None:
        _check_address(address)
        real_connect(self, address)

    def guarded_connect_ex(self: socket.socket, address: Any) -> int:
        _check_address(address)
        result: int = real_connect_ex(self, address)
        return result

    def guarded_create_connection(
        address: tuple[str, int], *args: Any, **kwargs: Any
    ) -> socket.socket:
        _check_address(address)
        return real_create_connection(address, *args, **kwargs)

    monkeypatch.setattr(socket.socket, "connect", guarded_connect)
    monkeypatch.setattr(socket.socket, "connect_ex", guarded_connect_ex)
    monkeypatch.setattr(socket, "create_connection", guarded_create_connection)
