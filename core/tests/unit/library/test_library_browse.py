"""Юнит-тесты browse.py: диски, кириллица, пробелы, длинные пути, ошибки (CH-12)."""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from sbx_studio.library.browse import browse
from sbx_studio.platform.paths import long_path
from sbx_studio.shared.problems import CodeError


def test_browse_root_lists_drives() -> None:
    result = browse(None)
    assert result.path is None and result.parent is None
    assert result.entries, "диски не найдены"
    assert all(entry.kind == "drive" for entry in result.entries)
    assert any(entry.name.lower().startswith("c:") for entry in result.entries)
    result_by_empty = browse("   ")
    assert [entry.path for entry in result_by_empty.entries] == [
        entry.path for entry in result.entries
    ]


def test_browse_folder_with_cyrillic_and_spaces(tmp_path: Path) -> None:
    inner = tmp_path / "Отчёты за год"
    inner.mkdir()
    (inner / "library.yaml").write_bytes("schema: 1\ntitle: Вложенная библиотека\n".encode("utf-8"))
    result = browse(str(tmp_path))
    assert result.path == str(tmp_path)
    names = [entry.name for entry in result.entries]
    assert names == ["Отчёты за год"]
    assert result.entries[0].has_manifest is True
    assert result.entries[0].kind == "dir"
    assert result.parent == str(tmp_path.parent)


def test_browse_detects_library_by_manifest(tmp_path: Path) -> None:
    (tmp_path / "простая папка").mkdir()
    result = browse(str(tmp_path))
    assert result.entries[0].has_manifest is False
    assert [entry.name for entry in result.entries] == ["простая папка"]


def test_browse_parent_of_drive_root_is_none(tmp_path: Path) -> None:
    if os.name != "nt":
        return  # проверка корня диска только на Windows
    drive_root = Path("C:\\")
    result = browse(str(drive_root))
    assert result.parent is None
    assert result.path == str(drive_root)
    assert len(result.entries) > 0


def test_browse_missing_path_is_not_found(tmp_path: Path) -> None:
    with pytest.raises(CodeError) as caught:
        browse(str(tmp_path / "нет такой папки"))
    assert caught.value.body.code == "browse.not_found"


def test_browse_file_instead_of_folder_is_not_found(tmp_path: Path) -> None:
    target = tmp_path / "файл.txt"
    target.write_bytes(b"x")
    with pytest.raises(CodeError) as caught:
        browse(str(target))
    assert caught.value.body.code == "browse.not_found"


def test_browse_long_path_over_260_chars(tmp_path: Path) -> None:
    deep = tmp_path
    for index in range(12):
        deep = deep / f"уровень-{index:02d}-с-длинным-именем-для-предела-260"
    deep.mkdir(parents=True)
    (deep / "library.yaml").write_bytes(b"schema: 1\n")
    assert len(str(deep)) > 260, f"путь недостаточно длинный: {len(str(deep))}"
    result = browse(str(deep))
    assert result.path == str(deep)
    # Браузер выбирает папки: файлы в списке не показываются.
    assert result.entries == []
    # Родительская папка открывается тем же способом.
    parent = browse(str(deep.parent))
    assert f"уровень-{11:02d}-с-длинным-именем-для-предела-260" in [
        entry.name for entry in parent.entries
    ]
    assert long_path(str(deep)).startswith("\\\\?\\")


def test_browse_returns_no_os_error_text(tmp_path: Path) -> None:
    missing = tmp_path / "失踪"
    with pytest.raises(CodeError) as caught:
        browse(str(missing))
    body = caught.value.body
    assert body.technical.startswith("FileNotFoundError")
    assert body.code == "browse.not_found"
