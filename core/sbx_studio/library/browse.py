"""Браузер каталогов на стороне ядра (FR-SBX-03, TD-08, проверка CH-12).

Работает и в браузере: диски, сетевые папки UNC, длинные пути, кириллица и
пробелы. Ошибки ОС наружу не попадают — возвращаются кодированные
(`browse.not_found`, `browse.access_denied`).
"""

from __future__ import annotations

import os
from pathlib import Path

from pydantic import Field

from sbx_studio.platform.paths import (
    display_path,
    list_drives,
    long_path,
    os_error_code,
)
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Params

MANIFEST_NAME = "library.yaml"


class BrowseEntry(CamelModel):
    """Запись каталога: папка или диск; `has_manifest` — папка является библиотекой."""

    name: str
    path: str
    kind: str  # "dir" | "drive"
    has_manifest: bool = False


class BrowseResult(CamelModel):
    """Ответ браузера: текущая папка, родительская и записи; корень — список дисков."""

    path: str | None = None
    parent: str | None = None
    entries: list[BrowseEntry] = Field(default_factory=list)


def browse(path: str | None) -> BrowseResult:
    """Открывает папку или корень с дисками; ошибки ОС отдаёт кодами (CH-12)."""
    if path is None or not path.strip():
        return _browse_root()
    target = display_path(path)
    try:
        raw_entries = sorted(
            os.scandir(long_path(target)),
            key=lambda entry: (not entry.is_dir(), entry.name.lower()),
        )
    except OSError as error:
        raise CodeError(_browse_error(error)) from error
    entries = [_entry(entry, target) for entry in raw_entries if entry.is_dir()]
    return BrowseResult(path=target, parent=_parent_of(target), entries=entries)


def _browse_root() -> BrowseResult:
    entries = [
        BrowseEntry(name=drive, path=drive, kind="drive", has_manifest=False)
        for drive in list_drives()
    ]
    return BrowseResult(path=None, parent=None, entries=entries)


def _entry(entry: os.DirEntry[str], target: str) -> BrowseEntry:
    child = os.path.join(target, entry.name)
    has_manifest = (Path(long_path(child)) / MANIFEST_NAME).exists()
    return BrowseEntry(name=entry.name, path=child, kind="dir", has_manifest=has_manifest)


def _parent_of(target: str) -> str | None:
    anchor = Path(target).anchor
    if os.path.abspath(target) == os.path.abspath(anchor):
        return None  # корень диска или UNC-папки: выше только список дисков
    return display_path(os.path.join(target, os.pardir))


def _browse_error(error: OSError) -> ErrorBody:
    code = os_error_code(error)
    technical = f"{type(error).__name__}: {error}"
    params: Params = {"path": getattr(error, "filename", None) or ""}
    if code == "browse.not_found":
        return ErrorBody(
            code=code,
            params=params,
            technical=technical,
            hints=["browse.pick_existing"],
        )
    return ErrorBody(
        code=code,
        params=params,
        technical=technical,
        hints=["browse.pick_another"],
    )
