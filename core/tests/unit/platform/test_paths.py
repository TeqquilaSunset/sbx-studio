"""Юнит-тесты paths.py: длинные пути, UNC, диски, кодировка ошибок ОС."""

from __future__ import annotations

import os
from pathlib import Path

from sbx_studio.platform.paths import (
    display_path,
    list_drives,
    long_path,
    os_error_code,
)


def test_long_path_adds_extended_prefix(tmp_path: Path) -> None:
    if os.name != "nt":
        return  # проверка только на Windows
    prefixed = long_path(tmp_path)
    assert prefixed.startswith("\\\\?\\")
    assert long_path(prefixed) == prefixed  # повторный вызов не дублирует префикс
    assert display_path(prefixed) == str(tmp_path.resolve())


def test_long_path_for_unc() -> None:
    if os.name != "nt":
        return
    prefixed = long_path("\\\\server\\share\\folder")
    assert prefixed == "\\\\?\\UNC\\server\\share\\folder"


def test_list_drives_is_not_empty(tmp_path: Path) -> None:
    drives = list_drives()
    assert drives, "диски не найдены"
    assert any(drive.lower().startswith("c:") for drive in drives)
    for drive in drives:
        assert drive.endswith("\\")


def test_file_not_found_maps_to_not_found(tmp_path: Path) -> None:
    error = FileNotFoundError(2, "The system cannot find the file", str(tmp_path / "nope"))
    assert os_error_code(error) == "browse.not_found"


def test_permission_error_maps_to_access_denied(tmp_path: Path) -> None:
    error = PermissionError(5, "Access is denied", str(tmp_path))
    assert os_error_code(error) == "browse.access_denied"
    network = OSError(53, "The network path was not found")
    network.winerror = 53  # type: ignore[attr-defined]
    assert os_error_code(network) == "browse.access_denied"
