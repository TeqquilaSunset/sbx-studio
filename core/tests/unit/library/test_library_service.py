"""Юнит-тесты service.py: создание со стартовым набором, подключение, текущая, запись."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from sbx_studio.library.service import (
    MANIFEST_NAME,
    LibraryDocument,
    LibraryService,
)
from sbx_studio.library.watcher import LibraryChange
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import SettingsStore


@pytest.fixture()
def settings(tmp_path: Path) -> SettingsStore:
    return SettingsStore(tmp_path / "settings.json")


@pytest.fixture()
def workspace(tmp_path: Path) -> Path:
    root = tmp_path / "workspaces"
    root.mkdir()
    return root


def code_of(error: CodeError) -> str:
    return error.body.code


def test_create_library_writes_starter_set(settings: SettingsStore, workspace: Path) -> None:
    target = workspace / "demo"
    info = LibraryService(settings).create_library(target, "Демо библиотека")
    assert info.id.startswith("lib-")
    assert info.is_current
    assert (target / MANIFEST_NAME).is_file()
    assert (target / ".gitignore").read_text(encoding="utf-8") == ".studio/\n"
    manifest = (target / MANIFEST_NAME).read_text(encoding="utf-8")
    assert "schema: 1" in manifest and "title: Демо библиотека" in manifest
    assert "Манифест" in manifest  # поясняющий комментарий
    group = (target / "groups" / "opencode.yaml").read_text("utf-8")
    assert 'title: "OpenCode"' in group
    image = (target / "images" / "opencode.yaml").read_text(encoding="utf-8")
    assert "kind: opencode" in image and "port: 4096" in image
    assert "tools:" not in image  # агент без инструментов
    stored = json.loads(settings.path.read_text(encoding="utf-8"))
    assert stored["libraries"][0]["path"] == str(target)
    assert stored["currentLibrary"] == info.id


def test_create_library_on_existing_library_fails(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    target = workspace / "demo"
    service.create_library(target)
    with pytest.raises(CodeError) as caught:
        service.create_library(target)
    assert code_of(caught.value) == "library.already_exists"


def test_create_library_with_relative_path_fails(settings: SettingsStore) -> None:
    with pytest.raises(CodeError) as caught:
        LibraryService(settings).create_library(Path("relative/path"))
    assert code_of(caught.value) == "library.path_invalid"


def test_attach_requires_manifest(settings: SettingsStore, workspace: Path) -> None:
    empty = workspace / "empty"
    empty.mkdir()
    with pytest.raises(CodeError) as caught:
        LibraryService(settings).attach_library(empty)
    assert code_of(caught.value) == "library.manifest_missing"


def test_attach_reads_title_from_manifest(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    created = service.create_library(workspace / "first", "Первая")
    (workspace / "second").mkdir()
    (workspace / "second" / MANIFEST_NAME).write_bytes("schema: 1\ntitle: Вторая\n".encode())
    attached = service.attach_library(workspace / "second")
    names = [item.name for item in service.list_libraries()]
    assert names == ["Первая", "Вторая"]
    assert created.is_current
    assert not attached.is_current
    assert service.set_current(attached.id).is_current


def test_attach_same_path_twice_fails(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    target = workspace / "demo"
    service.create_library(target)
    with pytest.raises(CodeError) as caught:
        service.attach_library(target)
    assert code_of(caught.value) == "library.already_attached"


def test_cannot_remove_last_library(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    info = service.create_library(workspace / "only")
    with pytest.raises(CodeError) as caught:
        service.remove_library(info.id)
    assert code_of(caught.value) == "library.last_one"


def test_remove_library_keeps_files(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    first = service.create_library(workspace / "first", "Первая")
    second = service.create_library(workspace / "second", "Вторая")
    service.set_current(second.id)
    service.remove_library(second.id)
    remaining = service.list_libraries()
    assert [item.id for item in remaining] == [first.id]
    assert remaining[0].is_current  # нормализация настроек выбирает первую
    assert (workspace / "second" / MANIFEST_NAME).is_file()  # файлы не тронуты


def test_rename_library_updates_list(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    info = service.create_library(workspace / "demo", "Старое")
    renamed = service.rename_library(info.id, "Новое имя")
    assert renamed.name == "Новое имя"
    with pytest.raises(CodeError) as caught:
        service.rename_library("lib-ffffffff", "Любое")
    assert code_of(caught.value) == "library.not_found"


def test_current_without_libraries_raises(settings: SettingsStore) -> None:
    with pytest.raises(CodeError) as caught:
        LibraryService(settings).current()
    assert code_of(caught.value) == "library.no_current"


def test_get_returns_library_object(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    info = service.create_library(workspace / "demo")
    library = service.get(info.id)
    assert library.id == info.id
    assert library.root == workspace / "demo"
    manifest = library.manifest()
    assert isinstance(manifest, LibraryDocument)
    assert manifest.model.title == "demo"


def test_write_document_preserves_comment_bytes(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    document = library.read_document("group", "opencode")
    original = (library.root / "groups" / "opencode.yaml").read_bytes()
    comment_lines = [
        line for line in original.decode("utf-8").splitlines(keepends=True) if "#" in line
    ]
    data = document.document_json()
    data["title"] = "OpenCode переименованная"
    saved = library.write_document("group", "opencode", data, document.hash)
    assert saved.model.title == "OpenCode переименованная"
    updated = (library.root / "groups" / "opencode.yaml").read_bytes().decode("utf-8")
    for comment in comment_lines:
        assert comment in updated  # комментарии сохранены побайтово
    history = library.root / ".studio" / "history" / "groups"
    assert (history / "opencode.yaml.1").read_bytes() == original


def test_write_document_detects_stale_base_hash(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    document = library.read_document("group", "opencode")
    data = document.document_json()
    data["title"] = "Другая"
    with pytest.raises(CodeError) as caught:
        library.write_document("group", "opencode", data, "0" * 64)
    assert code_of(caught.value) == "library.file_changed"


def test_write_document_validates_rules(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    document = library.read_document("group", "opencode")
    data = document.document_json()
    data["hosts"].append("https://bad.example.com")
    with pytest.raises(CodeError) as caught:
        library.write_document("group", "opencode", data, document.hash)
    assert code_of(caught.value) == "library.validation_failed"
    codes = [issue.code for issue in caught.value.body.details]
    assert "host.scheme" in codes
    # файл не записан
    assert library.read_document("group", "opencode").model.title == "OpenCode"


def test_write_new_document_and_history(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    data = {
        "schema": 1,
        "title": "Новая группа",
        "hosts": ["example.org:443"],
    }
    saved = library.write_document("group", "new-group", data, None)
    assert saved.model.title == "Новая группа"
    text = (library.root / "groups" / "new-group.yaml").read_text("utf-8")
    assert text == "schema: 1\ntitle: Новая группа\nhosts:\n  - example.org:443\n"


def test_delete_group_in_use_reports_referencers(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    with pytest.raises(CodeError) as caught:
        library.delete_document("group", "opencode")
    assert code_of(caught.value) == "network.group_in_use"
    files = {issue.file for issue in caught.value.body.details}
    assert files == {"images/opencode.yaml"}
    assert (library.root / "groups" / "opencode.yaml").is_file()


def test_delete_unused_group_moves_to_history(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    library.write_document(
        "group",
        "spare",
        {"schema": 1, "title": "Запасная", "hosts": ["spare.example.com"]},
        None,
    )
    library.delete_document("group", "spare")
    assert not (library.root / "groups" / "spare.yaml").exists()
    history = library.root / ".studio" / "history" / "groups" / "spare.yaml.1"
    assert history.is_file()


def test_source_rejects_escaping_paths(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    source = library.source("groups/opencode.yaml")
    assert source.hash and source.content.startswith("#")
    with pytest.raises(CodeError) as caught:
        library.source("../settings.json")
    assert code_of(caught.value) == "library.path_escape"
    with pytest.raises(CodeError) as caught:
        library.source("groups/../../etc/passwd")
    assert code_of(caught.value) == "library.path_escape"
    with pytest.raises(CodeError) as caught:
        library.source("groups/nothing.yaml")
    assert code_of(caught.value) == "file.not_found"


def test_list_documents_and_counts(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    groups = library.list_documents("group")
    assert [item.id for item in groups] == ["opencode"]
    assert groups[0].title == "OpenCode"
    counts = library.counts()
    assert counts["group"] == 1
    assert counts["image"] == 1
    assert counts["certificate"] == 0


def test_files_tree_excludes_studio(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    (library.root / ".studio" / "dist").mkdir(parents=True)
    tree = library.files_tree()
    names = [child.name for child in tree.children]
    assert "groups" in names and "images" in names
    assert ".studio" not in names


def test_external_change_notifies_handler(settings: SettingsStore, workspace: Path) -> None:
    import time

    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    received: list[LibraryChange] = []
    service.set_change_handler(received.append)
    time.sleep(0.01)
    (library.root / "groups" / "opencode.yaml").write_bytes(
        "schema: 1\ntitle: Внешняя правка\nhosts:\n  - opencode.ai:443\n".encode()
    )
    document = library.read_document("group", "opencode")  # чтение проверяет изменения
    assert document.model.title == "Внешняя правка"
    assert len(received) == 1
    assert received[0].library == library.id
    assert received[0].files == ["groups/opencode.yaml"]
    hashes = received[0].data["hashes"]
    assert isinstance(hashes, dict) and "groups/opencode.yaml" in hashes
    # повторное чтение без изменений не уведомляет
    library.read_document("group", "opencode")
    assert len(received) == 1


def test_validate_library_through_service(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    result = library.validate()
    assert result.ok, [issue.code for issue in result.issues]
    (library.root / "images" / "broken!.yaml").write_bytes(
        b"schema: 1\ntitle: x\nversion: bad\nagent: {}\n"
    )
    result = library.validate()
    assert not result.ok
    assert any(issue.code == "image.name_invalid" for issue in result.issues)
