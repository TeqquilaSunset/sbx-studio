"""Открытие внешнего окна терминала с командой (FR-SBX-08, FR-CLI-05, FR-PRF-08).

Платформенный код: единственное место, где ядро открывает новое окно
системного терминала. Команду собирает вызывающий код из проверенных частей
(``sandboxes/terminal.py``) и передаёт списком аргументов — здесь она не
разбирается и через оболочку команд не проходит. На Windows открывается
Windows Terminal (``wt.exe``), если он есть, иначе классическая консоль.
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

_logger = logging.getLogger(__name__)

type TerminalKind = Literal["windows_terminal", "console"]

#: Предел длины заголовка окна — как у имени ярлыка.
_TITLE_MAX = 120
#: Спецсимволы cmd.exe, экранируемые знаком ^ вне кавычек.
_CMD_TITLE_SPECIAL = frozenset('^%&|<>()!"')


class TerminalError(RuntimeError):
    """Окно терминала открыть не удалось; ``technical`` — причина для журнала."""

    def __init__(self, technical: str) -> None:
        super().__init__(technical)
        self.technical = technical


@dataclass(frozen=True)
class TerminalWindow:
    """Какое окно открыто: Windows Terminal или классическая консоль."""

    kind: TerminalKind


def find_windows_terminal() -> str | None:
    """Путь к ``wt.exe`` (псевдоним приложения в WindowsApps) или ``None``."""
    return shutil.which("wt.exe")


def open_terminal(argv: Sequence[str], *, title: str, cwd: Path | None = None) -> TerminalWindow:
    """Открывает новое окно терминала, выполняющее ``argv``; окно остаётся после выхода команды.

    ``title`` — заголовок окна или вкладки, ``cwd`` — начальный каталог. В Windows
    Terminal команда становится содержимым новой вкладки нового окна; в
    классической консоли она выполняется через ``cmd /k``, чтобы окно не закрылось
    вместе с командой и в нём можно было прочитать итог.
    """
    if not argv:
        raise TerminalError("terminal command is empty")
    if sys.platform != "win32":
        raise TerminalError("external terminal is supported on Windows only")
    title = _clean_title(title)
    terminal = find_windows_terminal()
    try:
        if terminal is not None:
            # -w new: отдельное окно, а не вкладка в последнем открытом.
            subprocess.Popen(
                [terminal, "-w", "new", "new-tab", "--title", title, *argv],
                cwd=None if cwd is None or not cwd.is_dir() else cwd,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW,
                close_fds=True,
            )
            return TerminalWindow(kind="windows_terminal")
        # Popen получает строку целиком: списком он экранировал бы кавычки заголовка
        # обратными слэшами, чего cmd.exe не понимает. Заголовок экранирован по
        # правилам cmd.exe (^), команда собрана из проверенных частей.
        command_line = subprocess.list2cmdline(list(argv))
        title_part = f"title {_escape_cmd_title(title)} & " if title else ""
        subprocess.Popen(
            f"{_comspec()} /k {title_part}{command_line}",
            cwd=None if cwd is None or not cwd.is_dir() else cwd,
            stdin=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NEW_CONSOLE,
            close_fds=True,
        )
        return TerminalWindow(kind="console")
    except OSError as error:
        _logger.warning("could not open terminal window: %s", error)
        raise TerminalError(f"could not open terminal window: {error}") from error


def _comspec() -> str:
    return os.environ.get("COMSPEC", "cmd.exe")


def _clean_title(title: str) -> str:
    """Заголовок окна без управляющих символов и не длиннее разумного предела."""
    cleaned = "".join(ch if ch.isprintable() else " " for ch in title).strip()
    if len(cleaned) <= _TITLE_MAX:
        return cleaned
    return cleaned[: _TITLE_MAX - 1] + "…"


def _escape_cmd_title(title: str) -> str:
    """Экранирует заголовок для командной строки cmd.exe (вне двойных кавычек)."""
    return "".join(f"^{ch}" if ch in _CMD_TITLE_SPECIAL else ch for ch in title)


__all__ = [
    "TerminalError",
    "TerminalKind",
    "TerminalWindow",
    "find_windows_terminal",
    "open_terminal",
]
