"""Внешний терминал песочницы: команда сеанса и открытие окна (FR-SBX-08, FR-CLI-05).

Сеанс ``agent`` — агент песочницы в новом окне (``sbx run --name``: поднимает
остановленную песочницу и запускает агента из её описания); сеанс ``shell`` —
оболочка внутри песочницы (``sbx exec -it ИМЯ bash``). Команда собирается из
пути к ``sbx`` и имени, проверенного правилами CLI: пользовательский текст в
неё не попадает, оболочка команд для запуска не используется.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Literal

from sbx_studio.platform.terminal import TerminalError, TerminalWindow, open_terminal
from sbx_studio.sbx.commands.sandboxes import sandbox_name_problem
from sbx_studio.shared.problems import CodeError, ErrorBody

type TerminalSession = Literal["agent", "shell"]

#: Журнал сервера агента OpenCode внутри песочницы (FR-SBX-06, вкладка «Журнал»).
AGENT_LOG_PATH = "/home/agent/.local/share/opencode/log/opencode.log"


def terminal_command(executable: str, name: str, session: TerminalSession) -> list[str]:
    """Аргументы окна терминала: путь к ``sbx`` и команда сеанса.

    Имя проверяется правилами CLI; недопустимое — ``sandbox.name_invalid`` с
    причиной — до какой-либо сборки команды.
    """
    problem = sandbox_name_problem(name)
    if problem is not None:
        raise CodeError(
            ErrorBody(
                code="sandbox.name_invalid",
                params={"name": name, "reason": problem},
                technical=f"sandbox name {name!r} is invalid: {problem}",
            )
        )
    if session == "agent":
        return [executable, "run", "--name", name]
    return [executable, "exec", "-it", name, "bash"]


def connection_command(name: str, session: TerminalSession) -> str:
    """Команда сеанса для показа и копирования в интерфейсе (без пути к ``sbx``)."""
    return f"sbx run --name {name}" if session == "agent" else f"sbx exec -it {name} bash"


def terminal_cwd(info_workspace: str | None) -> Path | None:
    """Начальный каталог окна — основная папка песочницы на хосте, если она существует."""
    if not info_workspace:
        return None
    path = Path(info_workspace)
    return path if path.is_dir() else None


def open_sandbox_terminal(
    prefix: Sequence[str],
    name: str,
    session: TerminalSession,
    *,
    cwd: Path | None = None,
) -> TerminalWindow:
    """Открывает окно терминала с сеансом песочницы; ``prefix`` — команда запуска ``sbx``.

    Адаптер запускает CLI одним исполняемым файлом; запись из нескольких частей
    (подделка для тестов) или отсутствующий файл окном не становится —
    ``TerminalError``.
    """
    if len(prefix) != 1:
        raise TerminalError("sandbox CLI is not a single executable path")
    executable = prefix[0]
    if not Path(executable).is_file():
        raise TerminalError(f"sandbox CLI not found: {executable}")
    return open_terminal(
        terminal_command(executable, name, session),
        title=f"sbx-studio: {name}",
        cwd=cwd,
    )


__all__ = [
    "AGENT_LOG_PATH",
    "TerminalSession",
    "connection_command",
    "open_sandbox_terminal",
    "terminal_command",
    "terminal_cwd",
]
