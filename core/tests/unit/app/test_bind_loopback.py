"""Привязка сокета ядра к петле: `SO_REUSEADDR` на POSIX (10.3.2, NFR-SEC-01).

Без опции повторный запуск ядра на фиксированном порту падал с EADDRINUSE,
пока соединения предыдущего запуска находились в TIME_WAIT — так ронялся
второй проход сквозных сценариев на ubuntu-latest (17.12.2026).
"""

from __future__ import annotations

import socket
import sys

import pytest

from sbx_studio.app.config import LOOPBACK_HOST
from sbx_studio.app.lifecycle import _bind_loopback

posix_only = pytest.mark.skipif(
    sys.platform == "win32",
    reason="SO_REUSEADDR ставится только на POSIX",
)


def test_binds_loopback_only() -> None:
    sock = _bind_loopback(0)
    try:
        assert sock.getsockname()[0] == LOOPBACK_HOST
        assert sock.getsockname()[1] > 0
    finally:
        sock.close()


@posix_only
def test_sets_reuse_address_on_posix() -> None:
    sock = _bind_loopback(0)
    try:
        assert sock.getsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR) == 1
    finally:
        sock.close()


@posix_only
def test_rebinds_right_after_connections_close() -> None:
    # Сервер закрывает соединение первым — его сторона уходит в TIME_WAIT.
    server = _bind_loopback(0)
    port = server.getsockname()[1]
    client = socket.create_connection((LOOPBACK_HOST, port), timeout=5)
    server.setblocking(True)
    accepted, _ = server.accept()
    accepted.close()
    client.close()
    server.close()

    again = _bind_loopback(port)
    try:
        assert again.getsockname() == (LOOPBACK_HOST, port)
    finally:
        again.close()
