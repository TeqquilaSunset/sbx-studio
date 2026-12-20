"""Источники сеансов терминала песочницы (FR-SBX-08, T-3.3.1): дескриптор и источник.

Дескриптор — тот же набор действий, что у ``platform.pty.PtySession``: писать
ввод, прерывать, менять размер, закрывать без сирот, узнавать состояние.
Источник открывает дескриптор для пары (песочница, вид сеанса); колбэки вывода
и завершения приходят из чужих потоков. Реализации — ``SbxTerminalSource``
(настоящий ``sbx`` в псевдотерминале) и ``DemoTerminalSource`` (имитация
оболочки в демо-режиме) — приходят задачей пакета.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Protocol

from sbx_studio.pty.service import PtySessionKind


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


__all__ = ["PtyHandle", "PtySource"]
