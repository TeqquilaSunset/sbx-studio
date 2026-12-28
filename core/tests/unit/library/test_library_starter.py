"""Стартовая библиотека (FR-ONB-07, 5.2.7): создание, проверка, непустая папка."""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.library.starter import create_starter_library
from sbx_studio.library.validate import validate_library
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.atomic import atomic_write_bytes


def test_starter_library_has_manifest_group_and_opencode_image(tmp_path: Path) -> None:
    root = tmp_path / "starter"
    create_starter_library(root)

    assert (root / "library.yaml").is_file()
    assert (root / ".gitignore").read_text(encoding="utf-8") == ".studio/\n"
    group = (root / "groups" / "opencode.yaml").read_text(encoding="utf-8")
    # Реальные хосты сайта и каталога моделей OpenCode: демо-группа содержит
    # выдуманные адреса .demo и для стартовой библиотеки не подходит.
    for host in (
        "opencode.ai:443",
        "*.opencode.ai:443",
        "models.dev:443",
        "*.models.dev:443",
    ):
        assert host in group
    image = (root / "images" / "opencode.yaml").read_text(encoding="utf-8")
    assert "kind: opencode" in image
    assert "port: 4096" in image
    assert "release:" not in image  # выпуск по умолчанию из каталога агентов
    assert "tools:" not in image  # агент без инструментов
    assert "- opencode" in image  # сеть — группа opencode

    result = validate_library(root)
    assert result.ok is True, result.issues


def test_starter_library_partial_failure_leaves_no_partial_state(tmp_path: Path) -> None:
    root = tmp_path / "starter"
    calls = 0

    def flaky_writer(target: Path, data: bytes) -> None:
        nonlocal calls
        calls += 1
        if calls == 2:
            raise PermissionError(13, "Access is denied")
        atomic_write_bytes(target, data)

    with pytest.raises(PermissionError):
        create_starter_library(root, writer=flaky_writer)

    assert not root.exists()
    assert list(tmp_path.iterdir()) == []
    create_starter_library(root)
    assert (root / "library.yaml").is_file()
    assert validate_library(root).ok is True


def test_starter_library_accepts_existing_empty_folder(tmp_path: Path) -> None:
    root = tmp_path / "empty"
    root.mkdir()
    create_starter_library(root)
    assert validate_library(root).ok is True


def test_starter_library_rejects_non_empty_folder(tmp_path: Path) -> None:
    root = tmp_path / "busy"
    root.mkdir()
    (root / "note.txt").write_text("не библиотека", encoding="utf-8")
    with pytest.raises(CodeError) as caught:
        create_starter_library(root)
    assert caught.value.body.code == "library.not_empty"


def test_starter_library_rejects_existing_manifest(tmp_path: Path) -> None:
    root = tmp_path / "existing"
    root.mkdir()
    (root / "library.yaml").write_text("schema: 1\ntitle: Old\n", encoding="utf-8")
    with pytest.raises(CodeError) as caught:
        create_starter_library(root)
    assert caught.value.body.code == "library.already_exists"
