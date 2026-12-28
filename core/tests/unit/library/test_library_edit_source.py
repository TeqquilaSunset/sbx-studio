"""Правка исходника YAML через ядро (T-3.9.1, FR-LIB-07, FR-IMG-06)."""

from __future__ import annotations

import logging
from pathlib import Path

import pytest

from sbx_studio.library.service import LibraryService
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import SettingsStore


@pytest.fixture()
def library(tmp_path: Path) -> LibraryService:
    service = LibraryService(SettingsStore(tmp_path / "settings.json"))
    service.create_library(tmp_path / "demo", "Демо")
    return service


def test_write_source_preserves_comments_and_history(library: LibraryService) -> None:
    bound = library.current()
    original = bound.source("images/opencode.yaml")
    updated_text = original.content.replace('version: "0.1.0"', 'version: "0.2.0"')
    assert updated_text != original.content

    saved = bound.write_source("images/opencode.yaml", updated_text, original.hash)

    assert saved.path == "images/opencode.yaml"
    assert saved.hash != original.hash
    assert 'version: "0.2.0"' in saved.content
    assert "# Образ с агентом OpenCode" in saved.content
    assert bound.read_document("image", "opencode").model.version == "0.2.0"
    history = bound.root / ".studio" / "history" / "images" / "opencode.yaml.1"
    assert history.read_text(encoding="utf-8") == original.content


def test_write_source_history_failure_still_saves(
    library: LibraryService, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    bound = library.current()
    original = bound.source("images/opencode.yaml")
    updated_text = original.content.replace('version: "0.1.0"', 'version: "0.2.0"')

    def failing_history(*args: object, **kwargs: object) -> None:
        raise PermissionError(13, "Access is denied")

    monkeypatch.setattr("sbx_studio.library.yaml_io.save_history", failing_history)
    with caplog.at_level(logging.WARNING, logger="sbx_studio.library.yaml_io"):
        saved = bound.write_source("images/opencode.yaml", updated_text, original.hash)

    assert 'version: "0.2.0"' in saved.content
    assert any("history write failed" in record.getMessage() for record in caplog.records)


def test_write_source_rejects_stale_base_hash(library: LibraryService) -> None:
    bound = library.current()
    original = bound.source("groups/opencode.yaml")
    before = (bound.root / "groups" / "opencode.yaml").read_bytes()
    with pytest.raises(CodeError) as caught:
        bound.write_source("groups/opencode.yaml", original.content + "\n", "0" * 64)
    assert caught.value.body.code == "library.file_changed"
    assert (bound.root / "groups" / "opencode.yaml").read_bytes() == before


def test_write_source_reports_yaml_syntax_with_line(library: LibraryService) -> None:
    bound = library.current()
    source = bound.source("groups/opencode.yaml")
    broken = 'schema: 1\ntitle: "Не закрытая строка\nhosts:\n  - opencode.ai:443\n'
    with pytest.raises(CodeError) as caught:
        bound.write_source("groups/opencode.yaml", broken, source.hash)
    error = caught.value.body
    assert error.code == "file.unreadable"
    assert error.details
    detail = error.details[0]
    assert detail.file == "groups/opencode.yaml"
    assert detail.code == "yaml.syntax"
    assert detail.line is not None and detail.line >= 1
    assert detail.column is not None and detail.column >= 1


def test_write_source_rejects_non_mapping_root(library: LibraryService) -> None:
    bound = library.current()
    source = bound.source("groups/opencode.yaml")
    with pytest.raises(CodeError) as caught:
        bound.write_source("groups/opencode.yaml", "- a\n- b\n", source.hash)
    error = caught.value.body
    assert error.code == "file.unreadable"
    assert error.details[0].code == "schema.invalid"


def test_write_source_reports_validation_issues_with_positions(library: LibraryService) -> None:
    bound = library.current()
    source = bound.source("images/opencode.yaml")
    invalid = source.content.replace('version: "0.1.0"', 'version: "не версия"')
    with pytest.raises(CodeError) as caught:
        bound.write_source("images/opencode.yaml", invalid, source.hash)
    error = caught.value.body
    assert error.code == "library.validation_failed"
    assert error.details
    detail = next(item for item in error.details if item.key == "version")
    assert detail.file == "images/opencode.yaml"
    assert detail.code == "schema.field_invalid"
    assert detail.line is not None and detail.column is not None
    # Файл не изменился при ошибке проверки.
    assert bound.source("images/opencode.yaml").hash == source.hash


def test_write_source_rejects_multi_document_source(library: LibraryService) -> None:
    bound = library.current()
    source = bound.source("images/opencode.yaml")
    multi = source.content + "\n---\nschema: 1\ntitle: Второй документ\n"
    path = bound.root / "images" / "opencode.yaml"
    before = path.read_bytes()
    history = bound.root / ".studio" / "history" / "images" / "opencode.yaml.1"

    with pytest.raises(CodeError) as caught:
        bound.write_source("images/opencode.yaml", multi, source.hash)

    error = caught.value.body
    assert error.code == "yaml.unsupported"
    assert error.params == {"file": "images/opencode.yaml", "reason": "multi_document"}
    assert error.hints == ["yaml.source_roundtrip"]
    assert path.read_bytes() == before
    assert not history.exists()


def test_write_source_rejects_source_outside_round_trip(library: LibraryService) -> None:
    bound = library.current()
    source = bound.source("groups/opencode.yaml")
    outside = source.content.replace("probe: https://opencode.ai", "probe: null")
    assert outside != source.content
    path = bound.root / "groups" / "opencode.yaml"
    before = path.read_bytes()
    history = bound.root / ".studio" / "history" / "groups" / "opencode.yaml.1"

    with pytest.raises(CodeError) as caught:
        bound.write_source("groups/opencode.yaml", outside, source.hash)

    error = caught.value.body
    assert error.code == "yaml.unsupported"
    assert error.params == {"file": "groups/opencode.yaml", "reason": "round_trip"}
    assert error.hints == ["yaml.source_roundtrip"]
    assert path.read_bytes() == before
    assert not history.exists()


def test_write_source_accepts_file_without_final_newline(library: LibraryService) -> None:
    # Файл, сохранённый внешним редактором без перевода строки в конце, — не
    # конструкция вне круга: исходник и форма сохраняются.
    bound = library.current()
    path = bound.root / "images" / "opencode.yaml"
    path.write_bytes(path.read_bytes().rstrip(b"\r\n"))
    source = bound.source("images/opencode.yaml")
    updated = source.content.replace('title: "OpenCode"', 'title: "OpenCode 2"')
    assert updated != source.content

    saved = bound.write_source("images/opencode.yaml", updated, source.hash)

    assert saved.content.endswith("\n")
    document = bound.read_document("image", "opencode")
    assert document.document_json()["title"] == "OpenCode 2"
    path.write_bytes(path.read_bytes().rstrip(b"\r\n"))
    stale = bound.source("images/opencode.yaml")
    bound.write_document(
        "image",
        "opencode",
        {**document.document_json(), "title": "OpenCode 3"},
        stale.hash,
    )
    assert bound.read_document("image", "opencode").document_json()["title"] == "OpenCode 3"


def test_write_source_saves_manifest(library: LibraryService) -> None:
    bound = library.current()
    original = bound.source("library.yaml")
    updated = original.content.replace("title: Демо", "title: Демо обновлённое")
    assert updated != original.content

    saved = bound.write_source("library.yaml", updated, original.hash)

    assert saved.path == "library.yaml"
    assert "title: Демо обновлённое" in saved.content
    assert saved.hash != original.hash
    assert bound.manifest().model.title == "Демо обновлённое"
    history = bound.root / ".studio" / "history" / "library.yaml.1"
    assert history.is_file()


def test_write_source_rejects_non_yaml_and_missing(library: LibraryService) -> None:
    bound = library.current()
    gitignore = bound.source(".gitignore")
    with pytest.raises(CodeError) as caught:
        bound.write_source(".gitignore", "changed\n", gitignore.hash)
    assert caught.value.body.code == "file.kind_invalid"

    (bound.root / "other.yaml").write_text("schema: 1\n", encoding="utf-8")
    with pytest.raises(CodeError) as caught:
        bound.write_source("other.yaml", "schema: 1\n", None)
    assert caught.value.body.code == "file.kind_invalid"

    manifest = bound.source("library.yaml")
    with pytest.raises(CodeError) as caught:
        bound.write_source(
            "library.yaml", manifest.content.replace("title: Демо", 'title: ""'), manifest.hash
        )
    assert caught.value.body.code == "library.validation_failed"

    with pytest.raises(CodeError) as caught:
        bound.write_source("images/ghost.yaml", "schema: 1\n", None)
    assert caught.value.body.code == "file.not_found"

    with pytest.raises(CodeError) as caught:
        bound.write_source("../outside.yaml", "schema: 1\n", None)
    assert caught.value.body.code == "library.path_escape"
