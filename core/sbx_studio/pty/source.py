"""Источники сеансов терминала песочницы (FR-SBX-08, T-3.3.1): дескриптор и источник.

Дескриптор — тот же набор действий, что у ``platform.pty.PtySession``: писать
ввод, прерывать, менять размер, закрывать без сирот, узнавать состояние.
Источник открывает дескриптор для пары (песочница, вид сеанса); колбэки вывода
и завершения приходят из чужих потоков. Реализации: ``SbxTerminalSource``
(настоящий ``sbx`` в псевдотерминале) и ``DemoTerminalSource`` (имитация
оболочки в демо-режиме без процессов и потоков).
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import TYPE_CHECKING, Protocol

from sbx_studio.platform.processes import build_child_env
from sbx_studio.platform.pty import PtySession
from sbx_studio.sandboxes.terminal import client_prefix, session_command
from sbx_studio.shared.problems import CodeError, ErrorBody

if TYPE_CHECKING:
    from sbx_studio.pty.service import PtySessionKind
    from sbx_studio.sbx.client import SbxApi


class PtyHandle(Protocol):
    """Дескриптор открытого сеанса: ввод, прерывание, размер, закрытие, состояние."""

    def write(self, text: str) -> None: ...

    def ctrl_c(self) -> None: ...

    def resize(self, rows: int, cols: int) -> None: ...

    def close(self) -> None: ...

    def is_alive(self) -> bool: ...

    def exit_code(self) -> int | None: ...


class PtySource(Protocol):
    """Источник сеансов: открывает дескриптор и подключает наблюдателей."""

    def open(
        self,
        sandbox: str,
        session: PtySessionKind,
        *,
        rows: int,
        cols: int,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> PtyHandle: ...


class SbxTerminalSource:
    """Источник сеансов настоящего ``sbx``: команда сеанса в псевдотерминале."""

    def __init__(self, client: SbxApi) -> None:
        self._client = client

    def open(
        self,
        sandbox: str,
        session: PtySessionKind,
        *,
        rows: int,
        cols: int,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> PtyHandle:
        """Открывает псевдотерминал с командой сеанса; без префикса CLI — ``system.demo``."""
        prefix = client_prefix(self._client)
        if prefix is None:
            raise CodeError(
                ErrorBody(
                    code="system.demo",
                    params={"name": sandbox},
                    technical="terminal is not opened without the sandbox CLI",
                )
            )
        env = build_child_env()
        # В интерактивном сеансе цвета нужны; телеметрия остаётся выключенной.
        env.pop("NO_COLOR", None)
        return PtySession(
            [*prefix, *session_command(sandbox, session)],
            env=env,
            rows=rows,
            cols=cols,
            on_output=on_output,
            on_exit=on_exit,
        )


_PROMPT = "bash-5.2$ "
_HELP_OUTPUT = "help\r\nls\r\npwd\r\nwhoami\r\nclear\r\nexit\r\n"
_CLEAR_SEQUENCE = "\x1b[2J\x1b[H"


def _opening_text(sandbox: str, session: PtySessionKind) -> str:
    """Начальные строки демо-сеанса для каждого вида (CH-16 для ``agent``)."""
    if session == "shell":
        return "sbx-studio demo shell\r\nbash-5.2$ "
    if session == "agent":
        return (
            f"✓ sandbox {sandbox} — started\r\n"
            f"○ shell — starting in sandbox {sandbox}\r\n"
            "workspace none\r\n"
            "bash-5.2$ "
        )
    return "OpenCode (demo)\r\nbash-5.2$ "


class _DemoTerminalHandle:
    """Дескриптор демо-сеанса: буфер строки, эхо, команды и завершение без потоков."""

    def __init__(
        self,
        *,
        sandbox: str,
        session: PtySessionKind,
        rows: int,
        cols: int,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> None:
        self._sandbox = sandbox
        self._session = session
        self._rows = rows
        self._cols = cols
        self._on_output = on_output
        self._on_exit = on_exit
        self._buffer = ""
        self._alive = True
        self._exit_code: int | None = None
        self._exit_reported = False
        self._lock = threading.Lock()

    @property
    def rows(self) -> int:
        """Текущая высота терминала (запоминается ``resize``)."""
        with self._lock:
            return self._rows

    @property
    def cols(self) -> int:
        """Текущая ширина терминала (запоминается ``resize``)."""
        with self._lock:
            return self._cols

    def start(self) -> None:
        """Отправляет начальные строки сеанса."""
        with self._lock:
            self._on_output(_opening_text(self._sandbox, self._session))

    def write(self, text: str) -> None:
        """Ввод по символам: эхо, строка, Backspace, Ctrl+C и управляющие."""
        exit_code: int | None = None
        with self._lock:
            if not self._alive:
                return
            chunks: list[str] = []
            for char in text:
                if not self._alive:
                    break
                if char in ("\r", "\n"):
                    chunks.append("\r\n")
                    response, exiting = self._execute_locked()
                    chunks.append(response)
                    if exiting:
                        self._alive = False
                        self._exit_code = 0
                        exit_code = 0
                        break
                    chunks.append(_PROMPT)
                elif char == "\x7f":
                    if self._buffer:
                        self._buffer = self._buffer[:-1]
                        chunks.append("\b \b")
                elif char == "\x03":
                    self._buffer = ""
                    chunks.append("^C\r\n" + _PROMPT)
                elif char.isprintable():
                    self._buffer += char
                    chunks.append(char)
                # Остальные управляющие символы игнорируются.
            output = "".join(chunks)
            if output:
                self._on_output(output)
            if exit_code is not None:
                self._report_exit_locked(exit_code)

    def _execute_locked(self) -> tuple[str, bool]:
        """Выполняет строку буфера по первому слову; буфер очищается."""
        words = self._buffer.split()
        self._buffer = ""
        if not words:
            return "", False
        command = words[0]
        if command == "exit":
            return "logout\r\n", True
        if command == "help":
            return _HELP_OUTPUT, False
        if command == "ls":
            return "app  data  README.md\r\n", False
        if command == "pwd":
            return "/workspace\r\n", False
        if command == "whoami":
            return "dev\r\n", False
        if command == "clear":
            return _CLEAR_SEQUENCE, False
        return f"bash: {command}: command not found\r\n", False

    def ctrl_c(self) -> None:
        """Прерывание — то же, что ``\\x03``."""
        with self._lock:
            if not self._alive:
                return
            self._buffer = ""
            self._on_output("^C\r\n" + _PROMPT)

    def resize(self, rows: int, cols: int) -> None:
        """Запоминает размер терминала."""
        with self._lock:
            self._rows = rows
            self._cols = cols

    def close(self) -> None:
        """Помечает сеанс завершённым; ``on_exit(None)`` — один раз."""
        with self._lock:
            self._alive = False
            if not self._exit_reported:
                self._report_exit_locked(None)

    def is_alive(self) -> bool:
        with self._lock:
            return self._alive

    def exit_code(self) -> int | None:
        with self._lock:
            return self._exit_code

    def _report_exit_locked(self, code: int | None) -> None:
        if self._exit_reported:
            return
        self._exit_reported = True
        self._on_exit(code)


class DemoTerminalSource:
    """Источник сеансов демо-режима: имитация оболочки без процессов и потоков."""

    def open(
        self,
        sandbox: str,
        session: PtySessionKind,
        *,
        rows: int,
        cols: int,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> PtyHandle:
        """Открывает демо-дескриптор и печатает начальные строки сеанса."""
        handle = _DemoTerminalHandle(
            sandbox=sandbox,
            session=session,
            rows=rows,
            cols=cols,
            on_output=on_output,
            on_exit=on_exit,
        )
        handle.start()
        return handle


__all__ = ["DemoTerminalSource", "PtyHandle", "PtySource", "SbxTerminalSource"]
