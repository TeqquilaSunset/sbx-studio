"""Внешний терминал песочницы: команда сеанса и открытие окна (FR-SBX-08, FR-CLI-05).

Сеанс ``agent`` — агент песочницы в новом окне (``sbx run --name``: поднимает
остановленную песочницу и запускает агента из её описания — для песочниц
приложения с агентом ``shell`` это оболочка); ``opencode`` — интерфейс агента
OpenCode в песочнице из образа с ним (``sbx exec -it ИМЯ -- opencode``);
``shell`` — оболочка внутри песочницы (``sbx exec -it ИМЯ bash``). Команда
собирается из пути к ``sbx`` и имени, проверенного правилами CLI:
пользовательский текст в неё не попадает, оболочка команд для запуска не
используется.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from sbx_studio.platform.terminal import (
    TerminalError,
    TerminalKind,
    TerminalWindow,
    open_terminal,
)
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import sandbox_name_problem
from sbx_studio.shared.problems import CodeError, ErrorBody

type TerminalSession = Literal["agent", "shell", "opencode"]

#: Вызов сеанса в окне терминала по его виду; имя подставляется проверенное.
_SESSION_COMMANDS: dict[str, tuple[str, ...]] = {
    "agent": ("run", "--name", "{name}"),
    "shell": ("exec", "-it", "{name}", "bash"),
    "opencode": ("exec", "-it", "{name}", "--", "opencode"),
}


def session_command(name: str, session: TerminalSession) -> list[str]:
    """Аргументы ``sbx`` для сеанса; имя проверяется правилами CLI.

    Недопустимое имя — ``sandbox.name_invalid`` с причиной — до сборки команды.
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
    return [part.format(name=name) for part in _SESSION_COMMANDS[session]]


def terminal_command(executable: str, name: str, session: TerminalSession) -> list[str]:
    """Аргументы окна терминала: путь к ``sbx`` и команда сеанса."""
    return [executable, *session_command(name, session)]


def connection_command(name: str, session: TerminalSession) -> str:
    """Команда сеанса для показа и копирования в интерфейсе (без пути к ``sbx``)."""
    return " ".join(["sbx", *session_command(name, session)])


def terminal_cwd(info_workspace: str | None) -> Path | None:
    """Начальный каталог окна — основная папка песочницы на хосте, если она существует."""
    if not info_workspace:
        return None
    path = Path(info_workspace)
    return path if path.is_dir() else None


def client_prefix(client: object) -> Sequence[str] | None:
    """Команда запуска ``sbx`` клиента адаптера; у подделки (демо-режим) — ``None``.

    ``SbxClient.prefix`` — метод, заглушки тестов держат атрибут.
    """
    raw = getattr(client, "prefix", None)
    if raw is None:
        return None
    return list(raw()) if callable(raw) else list(raw)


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


@dataclass(frozen=True)
class SandboxTerminal:
    """Открытый сеанс: песочница, вид сеанса, вид окна и команда для показа в интерфейсе."""

    sandbox: str
    session: TerminalSession
    kind: TerminalKind
    command: str


def open_terminal_for(client: SbxApi, name: str, session: TerminalSession) -> SandboxTerminal:
    """Сеанс терминала песочницы: сверяет песочницу по ``inspect`` и открывает окно.

    Подделка (демо-режим) настоящего CLI не имеет — ``prefix`` отсутствует, окно
    не открывается: ``system.demo``. Ошибки ``inspect`` и открытия окна идут выше как есть.
    """
    info = client.inspect(name)
    prefix = client_prefix(client)
    if prefix is None:
        raise CodeError(
            ErrorBody(
                code="system.demo",
                params={"name": name},
                technical="terminal is not opened without the sandbox CLI",
            )
        )
    command = connection_command(name, session)
    window = open_sandbox_terminal(prefix, name, session, cwd=terminal_cwd(info.workspace))
    return SandboxTerminal(sandbox=name, session=session, kind=window.kind, command=command)


__all__ = [
    "SandboxTerminal",
    "TerminalSession",
    "client_prefix",
    "connection_command",
    "open_sandbox_terminal",
    "open_terminal_for",
    "session_command",
    "terminal_command",
    "terminal_cwd",
]
