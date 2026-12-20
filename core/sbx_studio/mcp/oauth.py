"""Запуск OAuth MCP-сервера в псевдотерминале (FR-MCP-03, T-3.7.7).

``sbx mcp auth NAME [--scope …] [--no-scope]`` — интерактивный вход: CLI печатает
ссылку ``https://…``, вход завершается после подтверждения в браузере (сам ли CLI
открывает браузер — живьём не записано). Сценарий повторяет OAuth встроенного
сервиса (``environment/secret_oauth.py``): ждём ссылку в очищенном от
VT-последовательностей выводе (``find_login_url``), ждём код выхода до 5 минут,
при отмене — Ctrl+C и закрытие без сирот. Вывод терминала в журнал операции не
пишется: в нём бывают коды подтверждения и адреса страниц аккаунта.

Демо-режим: настоящий ``sbx`` отсутствует — ``DemoMcpOauthSource`` поднимает
``sbx.demo_no_record`` при запуске сеанса.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import build_child_env
from sbx_studio.platform.pty import DEFAULT_COLS, DEFAULT_ROWS, PtySession
from sbx_studio.sbx.commands.mcp_oauth import mcp_auth_args
from sbx_studio.sbx.interactive import AnsiStripper, find_login_url
from sbx_studio.sbx.parsers import SbxError

_logger = logging.getLogger(__name__)

#: Ожидание входа — не дольше 5 минут (как у ``sbx login`` и ``secret.oauth``).
OAUTH_TIMEOUT_S = 300.0

#: Такт опроса буфера вывода, ссылки и события отмены в сеансе.
POLL_INTERVAL_S = 0.05

#: Сколько ждём завершения после Ctrl+C, прежде чем закрыть сеанс принудительно.
CANCEL_GRACE_SEC = 2.0


def find_auth_url(text: str) -> str | None:
    """Первая ссылка входа в выводе — та же, что у ``sbx login``."""
    return find_login_url(text)


@dataclass(frozen=True, slots=True)
class McpOauthOutcome:
    """Итог сеанса авторизации: код выхода и причина остановки (таймаут, отмена)."""

    exit_code: int | None
    reason: str | None = None


class McpOauthSource(Protocol):
    """Источник сеансов ``sbx mcp auth``: настоящий CLI, подделка тестов или демо-отказ."""

    def run(
        self,
        name: str,
        scopes: Sequence[str],
        no_scope: bool,
        *,
        timeout: float = OAUTH_TIMEOUT_S,
        on_output: Callable[[str], None] | None = None,
        on_url: Callable[[str], None] | None = None,
        cancel: threading.Event | None = None,
    ) -> McpOauthOutcome: ...


class SbxMcpOauthSource:
    """Открывает ``sbx mcp auth <имя> …`` в псевдотерминале (10.5.5)."""

    def __init__(
        self,
        *,
        executable: str | Sequence[str] = "sbx",
        env_extra: dict[str, str] | None = None,
        rows: int = DEFAULT_ROWS,
        cols: int = DEFAULT_COLS,
    ) -> None:
        self._executable = [executable] if isinstance(executable, str) else list(executable)
        self._env_extra = env_extra
        self._rows = rows
        self._cols = cols

    def oauth_args(
        self, name: str, scopes: Sequence[str] = (), no_scope: bool = False
    ) -> list[str]:
        """Аргументы сеанса: префикс клиента и команда авторизации (для проверок)."""
        return [*self._executable, *mcp_auth_args(name, scopes, no_scope)]

    def run(
        self,
        name: str,
        scopes: Sequence[str] = (),
        no_scope: bool = False,
        *,
        timeout: float = OAUTH_TIMEOUT_S,
        on_output: Callable[[str], None] | None = None,
        on_url: Callable[[str], None] | None = None,
        cancel: threading.Event | None = None,
    ) -> McpOauthOutcome:
        """Ведёт сеанс до кода выхода, таймаута или отмены; закрывает сеанс в ``finally``.

        Блокирующий вызов: из обработчика операции идёт через поток. Ссылка
        входа, когда появилась, отдаётся ``on_url`` и больше никуда не пишется.
        """
        args = self.oauth_args(name, scopes, no_scope)
        stripper = AnsiStripper()
        lock = threading.Lock()
        chunks: list[str] = []
        exited = threading.Event()
        exit_state: dict[str, int | None] = {"code": None}
        url_seen: list[str] = []

        def on_exit(code: int | None) -> None:
            with lock:
                exit_state["code"] = code
            exited.set()

        def forward(chunk: str) -> None:
            cleaned = stripper.feed(chunk)
            if not cleaned:
                return
            with lock:
                chunks.append(cleaned)
            if on_output is not None:
                try:
                    on_output(cleaned)
                except Exception:  # наблюдатель не должен ронять сеанс
                    _logger.exception("mcp oauth output observer failed")

        session = PtySession(
            args,
            env=build_child_env(self._env_extra),
            rows=self._rows,
            cols=self._cols,
            on_output=forward,
            on_exit=on_exit,
        )

        def current_url() -> str | None:
            with lock:
                return find_auth_url("".join(chunks))

        deadline = time.monotonic() + timeout
        try:
            while True:
                if cancel is not None and cancel.is_set():
                    _interrupt_and_close(session)
                    return McpOauthOutcome(exit_code=None, reason="cancelled")
                if not url_seen:
                    url = current_url()
                    if url is not None:
                        url_seen.append(url)
                        if on_url is not None:
                            try:
                                on_url(url)
                            except Exception:  # наблюдатель не должен ронять сеанс
                                _logger.exception("mcp oauth url observer failed")
                if exited.is_set():
                    with lock:
                        code = exit_state.get("code")
                    return McpOauthOutcome(exit_code=code, reason=None)
                if time.monotonic() >= deadline:
                    _interrupt_and_close(session)
                    return McpOauthOutcome(exit_code=None, reason="timeout")
                time.sleep(POLL_INTERVAL_S)
        finally:
            session.close()


class DemoMcpOauthSource:
    """Демо-режим: настоящих процессов нет — отказ при запуске сеанса."""

    def run(
        self,
        name: str,
        scopes: Sequence[str] = (),
        no_scope: bool = False,
        *,
        timeout: float = OAUTH_TIMEOUT_S,
        on_output: Callable[[str], None] | None = None,
        on_url: Callable[[str], None] | None = None,
        cancel: threading.Event | None = None,
    ) -> McpOauthOutcome:
        del timeout, on_output, on_url, cancel
        args = mcp_auth_args(name, scopes, no_scope)
        raise SbxError(
            "sbx.demo_no_record",
            {"args": cast(JsonValue, list(args))},
            f"fake sbx: mcp auth for {name} is unavailable in demo",
        )


def _interrupt_and_close(session: PtySession) -> None:
    """Ctrl+C в сеансе (WinPTY) и пауза до завершения; закрытие — в ``finally``."""
    session.ctrl_c()
    deadline = time.monotonic() + CANCEL_GRACE_SEC
    while session.is_alive() and time.monotonic() < deadline:
        time.sleep(POLL_INTERVAL_S)


__all__ = [
    "CANCEL_GRACE_SEC",
    "OAUTH_TIMEOUT_S",
    "POLL_INTERVAL_S",
    "DemoMcpOauthSource",
    "McpOauthOutcome",
    "McpOauthSource",
    "SbxMcpOauthSource",
    "find_auth_url",
]
