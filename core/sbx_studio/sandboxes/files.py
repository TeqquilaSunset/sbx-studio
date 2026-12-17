"""Файлы песочницы и журнал агента (FR-SBX-06, вкладки «Файлы» и «Журнал»):
проверка пути, разбор вывода ``find``, модели ответа. Версия 0.1 — только
просмотр; выгрузка и загрузка — версия 0.2 (FR-SBX-09).
"""

from __future__ import annotations

import posixpath
from typing import Literal

from pydantic import Field

from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody

#: Журнал сервера агента OpenCode внутри песочницы.
AGENT_LOG_PATH = "/home/agent/.local/share/opencode/log/opencode.log"
#: Предельная длина пути, который принимает приложение.
MAX_PATH_LENGTH = 4096
#: Сколько последних строк журнала отдаётся по умолчанию.
DEFAULT_LOG_LINES = 200
#: Наибольшее число строк журнала за один запрос.
MAX_LOG_LINES = 2000

#: Тип записи ``find -printf %y`` → вид записи в ответе API.
_KIND_BY_TYPE: dict[str, Literal["dir", "file", "link", "other"]] = {
    "d": "dir",
    "f": "file",
    "l": "link",
}


class SandboxDirEntry(CamelModel):
    """Запись папки: имя, вид, размер, время изменения и цель ссылки."""

    name: str
    kind: Literal["dir", "file", "link", "other"]
    size: int | None = None  # у папок и ссылок — None
    modified_at: float | None = None  # эпоха, секунды
    target: str | None = None  # только у ссылки


class SandboxDirListing(CamelModel):
    """Содержимое папки песочницы."""

    sandbox: str
    path: str
    parent: str | None = None  # у корня — None
    entries: list[SandboxDirEntry] = Field(default_factory=list)


class AgentLog(CamelModel):
    """Хвост журнала сервера агента OpenCode."""

    sandbox: str
    path: str
    exists: bool
    lines: list[str] = Field(default_factory=list)


def _path_invalid(path: str, reason: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="sandbox.files.path_invalid",
            params={"path": path, "reason": reason},
            technical=f"sandbox path is invalid ({reason}): {path!r}",
        )
    )


def normalize_sandbox_path(path: str) -> str:
    """Путь внутри песочницы: пустой — корень, иначе абсолютный и нормированный."""
    if not path:
        return "/"
    if not path.startswith("/"):
        raise _path_invalid(path, "relative")
    if len(path) > MAX_PATH_LENGTH:
        raise _path_invalid(path, "length")
    if any(ord(char) < 32 or ord(char) == 127 for char in path):
        raise _path_invalid(path, "characters")
    return posixpath.normpath(path)


def parent_path(path: str) -> str | None:
    """Родительская папка пути; у корня родителя нет."""
    if path == "/":
        return None
    return posixpath.dirname(path)


def _not_dir(path: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="sandbox.files.not_dir",
            params={"path": path},
            technical=f"path is not a directory: {path}",
        )
    )


def _parse_epoch(text: str) -> float | None:
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def parse_dir_listing(path: str, stdout: str) -> list[SandboxDirEntry]:
    """Разбор вывода ``find -maxdepth 1 -printf '%y\\t%s\\t%T@\\t%l\\t%f\\n'``.

    Первая непустая строка описывает сам путь: если это не папка, ответ —
    ``sandbox.files.not_dir``. Остальные строки — записи; пустые строки
    пропускаются; папки идут первыми, внутри группы — по имени без учёта регистра.
    """
    lines = [line for line in stdout.splitlines() if line]
    if not lines:
        raise _not_dir(path)
    first = lines[0].split("\t", 4)
    if not first or first[0] != "d":
        raise _not_dir(path)

    entries: list[SandboxDirEntry] = []
    for line in lines[1:]:
        parts = line.split("\t", 4)
        if len(parts) < 5:
            continue
        kind_char, size_text, time_text, target_text, name = parts
        if not name:
            continue
        kind = _KIND_BY_TYPE.get(kind_char, "other")
        size: int | None = None
        if kind not in ("dir", "link"):
            try:
                parsed_size = int(size_text)
            except ValueError:
                parsed_size = -1
            if parsed_size >= 0:
                size = parsed_size
        entries.append(
            SandboxDirEntry(
                name=name,
                kind=kind,
                size=size,
                modified_at=_parse_epoch(time_text),
                target=target_text if kind == "link" and target_text else None,
            )
        )
    entries.sort(key=lambda entry: (0 if entry.kind == "dir" else 1, entry.name.casefold()))
    return entries


def listing_error(path: str, stderr: str) -> CodeError:
    """Ошибка команды ``find`` → код ошибки приложения."""
    if "No such file or directory" in stderr:
        code = "sandbox.files.not_found"
    elif "Permission denied" in stderr:
        code = "sandbox.files.permission_denied"
    elif "Not a directory" in stderr:
        code = "sandbox.files.not_dir"
    else:
        code = "sbx.command_failed"
    return CodeError(ErrorBody(code=code, params={"path": path}, technical=stderr.strip()))


__all__ = [
    "AGENT_LOG_PATH",
    "DEFAULT_LOG_LINES",
    "MAX_LOG_LINES",
    "MAX_PATH_LENGTH",
    "AgentLog",
    "SandboxDirEntry",
    "SandboxDirListing",
    "listing_error",
    "normalize_sandbox_path",
    "parent_path",
    "parse_dir_listing",
]
