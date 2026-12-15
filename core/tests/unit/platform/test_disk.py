"""Тесты свободного места: существующий каталог, вложенный путь, недоступный диск."""

from __future__ import annotations

import shutil
from pathlib import Path
from types import SimpleNamespace

import pytest

from sbx_studio.platform.disk import free_space
from sbx_studio.platform.paths import display_path, long_path
from sbx_studio.shared.problems import CodeError


def test_free_space_existing_directory(tmp_path: Path) -> None:
    value = free_space(tmp_path)

    assert isinstance(value, int)
    assert value >= 0


def test_free_space_missing_nested_path_uses_existing_parent(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []

    def fake_disk_usage(path: str) -> SimpleNamespace:
        calls.append(path)
        return SimpleNamespace(total=100, used=40, free=60)

    monkeypatch.setattr(shutil, "disk_usage", fake_disk_usage)

    assert free_space(tmp_path / "missing" / "deeper") == 60
    assert len(calls) == 1
    assert Path(display_path(calls[0])) == tmp_path


def test_free_space_unavailable_disk_raises_code_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def failing_disk_usage(path: str) -> SimpleNamespace:
        raise FileNotFoundError(2, "Drive is not ready")

    monkeypatch.setattr(shutil, "disk_usage", failing_disk_usage)

    with pytest.raises(CodeError) as caught:
        free_space(tmp_path)

    assert caught.value.body.code == "disk.unavailable"
    assert caught.value.body.params == {"reason": "FileNotFoundError"}


def test_free_space_passes_path_through_long_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: list[str | Path] = []

    def spy(path: str | Path) -> str:
        seen.append(path)
        return long_path(path)

    monkeypatch.setattr("sbx_studio.platform.disk.long_path", spy)
    monkeypatch.setattr(
        shutil,
        "disk_usage",
        lambda path: SimpleNamespace(total=2, used=1, free=1),
    )

    assert free_space(tmp_path) == 1
    assert seen == [str(tmp_path)]
