import os
from pathlib import Path

import pytest

from sbx_studio.store.atomic import atomic_write_bytes, to_json_bytes
from sbx_studio.store.settings import Settings


def test_write_creates_parents_and_replaces_content(tmp_path: Path) -> None:
    target = tmp_path / "nested" / "deeper" / "file.bin"
    atomic_write_bytes(target, b"first")
    atomic_write_bytes(target, b"second")

    assert target.read_bytes() == b"second"


def test_no_temporary_files_left_behind(tmp_path: Path) -> None:
    target = tmp_path / "file.bin"
    for index in range(5):
        atomic_write_bytes(target, f"v{index}".encode())

    assert [item.name for item in tmp_path.iterdir()] == ["file.bin"]


def test_failed_replace_keeps_old_content_and_removes_temporary_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    target = tmp_path / "file.bin"
    atomic_write_bytes(target, b"old")

    def refuse(src: object, dst: object) -> None:
        raise OSError("target is locked")

    monkeypatch.setattr(os, "replace", refuse)
    with pytest.raises(OSError, match="target is locked"):
        atomic_write_bytes(target, b"new")

    assert target.read_bytes() == b"old"
    assert [item.name for item in tmp_path.iterdir()] == ["file.bin"]


def test_to_json_bytes_is_readable_and_camel_case() -> None:
    data = to_json_bytes(Settings(theme="dark"))

    assert b'"theme": "dark"' in data
    assert data.endswith(b"\n")
