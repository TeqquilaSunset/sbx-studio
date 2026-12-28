"""Юнит-тесты service.py: создание со стартовым набором, подключение, текущая, запись."""

from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from ruamel.yaml.comments import CommentedMap

from sbx_studio.library import service as library_service_module
from sbx_studio.library.service import (
    MANIFEST_NAME,
    MAX_TREE_DEPTH,
    LibraryDocument,
    LibraryService,
)
from sbx_studio.library.validate import validate_document
from sbx_studio.library.watcher import LibraryChange
from sbx_studio.library.yaml_io import load_file
from sbx_studio.shared.problems import CodeError, Issue
from sbx_studio.store.atomic import atomic_write_bytes as real_write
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


def test_source_locked_file_gives_coded_error(
    settings: SettingsStore, workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()

    def locked(path: Path) -> bytes:
        raise PermissionError(13, "Access is denied")

    monkeypatch.setattr(Path, "read_bytes", locked)
    with pytest.raises(CodeError) as caught:
        library.source("groups/opencode.yaml")
    monkeypatch.undo()

    body = caught.value.body
    assert body.code == "file.unreadable"
    assert body.params == {"file": "groups/opencode.yaml", "reason": "PermissionError"}
    assert body.technical.startswith("PermissionError")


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


def test_counts_exclude_broken_files_and_report_them_separately(
    settings: SettingsStore, workspace: Path
) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    (library.root / "images" / "broken.yaml").write_bytes(b"schema: 1\ntitle: Broken\n")
    (library.root / "groups" / "broken.yaml").write_bytes(b"not: [valid\n")

    counts, broken = library.counts_and_broken()

    assert counts["image"] == 1
    assert counts["group"] == 1
    assert counts["manifest"] == 1
    assert broken == 2
    assert library.counts() == counts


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


# --- Пути: имя документа не выходит за корень (10.7, защита путей) ---


def test_write_document_rejects_name_escaping_root(
    settings: SettingsStore, workspace: Path
) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    document = library.read_document("group", "opencode")
    with pytest.raises(CodeError) as caught:
        library.write_document("group", "..\\..\\pwned", document.document_json(), document.hash)
    assert caught.value.body.code == "group.name_invalid"
    # Файл за корнем не появился ни на одном уровне.
    assert not (workspace / "pwned.yaml").exists()
    assert not (workspace.parent / "pwned.yaml").exists()


def test_read_and_delete_reject_names_escaping_root(
    settings: SettingsStore, workspace: Path
) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    outside = workspace / "victim.yaml"
    outside.write_bytes(b"schema: 1\n")
    with pytest.raises(CodeError) as caught:
        library.read_document("group", "..\\victim")
    assert caught.value.body.code == "group.name_invalid"
    with pytest.raises(CodeError) as caught:
        library.delete_document("group", "..\\victim")
    assert caught.value.body.code == "group.name_invalid"
    assert outside.is_file()  # чужой файл не тронут


def test_unknown_kind_is_coded_error(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    with pytest.raises(CodeError) as caught:
        library.read_document("no-such-kind", "x")
    assert caught.value.body.code == "file.kind_invalid"
    with pytest.raises(CodeError) as caught:
        library.write_document("no-such-kind", "x", {}, None)
    assert caught.value.body.code == "file.kind_invalid"


def test_certificate_without_model_is_coded_error(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    with pytest.raises(CodeError) as caught:
        library.read_document("certificate", "somecert")
    assert caught.value.body.code == "file.kind_invalid"
    with pytest.raises(CodeError) as caught:
        library.write_document("certificate", "somecert", {"schema": 1}, None)
    assert caught.value.body.code == "file.kind_invalid"


# --- Гонка параллельных сохранений (10.7.4, FR-LIB-06) ---


def test_parallel_saves_with_same_base_hash_exactly_one_wins(
    settings: SettingsStore, workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    document = library.read_document("group", "opencode")
    base_hash = document.hash
    original = (library.root / "groups" / "opencode.yaml").read_bytes()

    real_validate = validate_document
    first_in_rules = threading.Event()

    def slow_validate(kind: str, name: str | None, node: CommentedMap) -> list[Issue]:
        # Первый поток задержан внутри проверки: второй успевает дойти до блокировки.
        if not first_in_rules.is_set():
            first_in_rules.set()
            time.sleep(0.2)
        return real_validate(kind, name, node)

    monkeypatch.setattr(library_service_module, "validate_document", slow_validate)

    def save(title: str) -> LibraryDocument | CodeError:
        data = document.document_json()
        data["title"] = title
        try:
            return library.write_document("group", "opencode", data, base_hash)
        except CodeError as error:
            return error

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(save, "Первая правка")
        second = pool.submit(save, "Вторая правка")
        results = (first.result(), second.result())

    outcomes = []
    for result in results:
        if isinstance(result, LibraryDocument):
            outcomes.append(("saved", result.model.title))
        else:
            assert isinstance(result, CodeError)
            outcomes.append(("failed", result.body.code))
    winners = [title for state, title in outcomes if state == "saved"]
    assert len(winners) == 1, outcomes  # ровно один успех
    assert all(
        state == "failed" and title == "library.file_changed"
        for state, title in outcomes
        if state == "failed"
    ), outcomes
    saved = (library.root / "groups" / "opencode.yaml").read_text("utf-8")
    assert winners[0] in saved  # победившая правка записана
    history = library.root / ".studio" / "history" / "groups" / "opencode.yaml.1"
    assert history.read_bytes() == original  # исходник — в истории


# --- События своего сохранения (10.7.5) ---


def test_own_save_emits_single_change_event(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    received: list[LibraryChange] = []
    service.set_change_handler(received.append)
    service.start_watching()
    try:
        document = library.read_document("group", "opencode")
        data = document.document_json()
        data["title"] = "Правка"
        library.write_document("group", "opencode", data, document.hash)
        # Тики таймера наблюдателя: своего изменения он не видит повторно.
        for _ in range(3):
            library.watcher.run_once(
                lambda changes: received.append(
                    LibraryChange(
                        library=library.id, files=[item.path for item in changes], data={}
                    )
                )
            )
    finally:
        service.stop_watching()
    assert len(received) == 1
    assert received[0].files == ["groups/opencode.yaml"]


# --- Стартовый набор: манифест и предел имени ---


@pytest.mark.parametrize(
    "name",
    ["Работа: проекты", "[x]", "123", "true", "null", "#коммент", 'кавычки" внутри', "- тире"],
)
def test_starter_manifest_survives_tricky_names(
    settings: SettingsStore, workspace: Path, name: str
) -> None:
    service = LibraryService(settings)
    target = workspace / f"lib{abs(hash(name)) % 100000}"
    info = service.create_library(target, name)
    node, _ = load_file(Path(info.path) / MANIFEST_NAME)
    assert str(node.get("title")) == name  # тип строки и значение на месте


def test_long_name_is_rejected_before_any_files(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    target = workspace / "longname"
    with pytest.raises(CodeError) as caught:
        service.create_library(target, "Д" * 81)
    assert caught.value.body.code == "library.name_invalid"
    assert not target.exists()  # никаких файлов на диске
    with pytest.raises(CodeError) as caught:
        service.create_library(target, "с переводом\nстроки")
    assert caught.value.body.code == "library.name_invalid"
    assert not target.exists()


# --- Файловые ошибки наружу не выходят ---


def test_locked_file_gives_coded_error(
    settings: SettingsStore, workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()

    def locked(path: Path) -> bytes:
        raise PermissionError(13, "Access is denied")

    monkeypatch.setattr(Path, "read_bytes", locked)
    with pytest.raises(CodeError) as caught:
        library.read_document("group", "opencode")
    monkeypatch.undo()
    assert caught.value.body.code == "file.unreadable"
    assert caught.value.body.technical.startswith("PermissionError")


def test_write_document_history_failure_returns_warning_and_saves(
    settings: SettingsStore,
    workspace: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    document = library.read_document("group", "opencode")
    data = document.document_json()
    data["title"] = "Другая"

    def failing_history(*args: object, **kwargs: object) -> None:
        raise PermissionError(13, "Access is denied")

    monkeypatch.setattr("sbx_studio.library.yaml_io.save_history", failing_history)
    with caplog.at_level(logging.WARNING, logger="sbx_studio.library.yaml_io"):
        saved = library.write_document("group", "opencode", data, document.hash)

    assert saved.model.title == "Другая"
    assert [issue.code for issue in saved.warnings] == ["library.history_failed"]
    assert saved.warnings[0].params == {"file": "groups/opencode.yaml"}
    saved_text = (library.root / "groups" / "opencode.yaml").read_text("utf-8")
    assert "Другая" in saved_text
    assert any("history write failed" in record.getMessage() for record in caplog.records)


def test_create_library_retry_after_partial_failure_succeeds(
    settings: SettingsStore, workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = LibraryService(settings)
    calls = 0

    def flaky_write(path: Path, data: bytes) -> None:
        nonlocal calls
        calls += 1
        if calls == 2:
            raise PermissionError(13, "Access is denied")
        real_write(path, data)

    monkeypatch.setattr(library_service_module, "atomic_write_bytes", flaky_write)
    target = workspace / "demo"
    with pytest.raises(CodeError) as caught:
        service.create_library(target, "Демо")
    assert code_of(caught.value) == "library.path_invalid"
    assert not target.exists()
    assert list(workspace.iterdir()) == []

    monkeypatch.setattr(library_service_module, "atomic_write_bytes", real_write)
    info = service.create_library(target, "Демо")
    assert info.is_current
    assert (target / MANIFEST_NAME).is_file()


def test_create_library_in_protected_root_gives_coded_error(
    settings: SettingsStore, workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def denied(path: Path, data: bytes) -> None:
        raise PermissionError(13, "Access is denied")

    monkeypatch.setattr(library_service_module, "atomic_write_bytes", denied)
    target = workspace / "denied"
    with pytest.raises(CodeError) as caught:
        LibraryService(settings).create_library(target, "Новая")
    monkeypatch.undo()
    assert caught.value.body.code == "library.path_invalid"
    assert caught.value.body.technical.startswith("PermissionError")
    assert not (target / MANIFEST_NAME).exists()


# --- Подключение той же папки под другим написанием ---


def test_attach_same_root_via_link_is_rejected(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    link = workspace / "demo-link"
    created = False
    if sys.platform == "win32":
        result = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(link), str(workspace / "demo")],
            capture_output=True,
            check=False,
        )
        created = result.returncode == 0
    else:
        try:
            os.symlink(workspace / "demo", link)
            created = True
        except OSError:
            created = False
    if not created:
        pytest.skip("не удалось создать junction/symlink в этом окружении")
    try:
        with pytest.raises(CodeError) as caught:
            service.attach_library(link)
        assert caught.value.body.code == "library.already_attached"
        # В списке одна запись с исходным написанием пути.
        assert [item.path for item in service.list_libraries()] == [str(workspace / "demo")]
    finally:
        os.rmdir(link)  # убирает только саму ссылку, не цель


# --- Дерево файлов: глубина и точки повторного входа ---


def _depth(node: object) -> int:
    children = getattr(node, "children", [])
    return 1 + max((_depth(child) for child in children), default=0)


def test_files_tree_depth_is_limited(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    deep = library.root / Path(*[f"level-{n}" for n in range(24)])
    deep.mkdir(parents=True)
    (deep / "deep.yaml").write_bytes(b"schema: 1\n")
    tree = library.files_tree()
    # Корень плюс не более MAX_TREE_DEPTH уровней каталогов; глубже — узлы без детей.
    assert _depth(tree) <= MAX_TREE_DEPTH + 2


def test_files_tree_does_not_follow_reentry(settings: SettingsStore, workspace: Path) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    loop = library.root / "loop"
    created = False
    if sys.platform == "win32":
        result = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(loop), str(library.root)],
            capture_output=True,
            check=False,
        )
        created = result.returncode == 0
    else:
        try:
            os.symlink(library.root, loop)
            created = True
        except OSError:
            created = False
    if not created:
        pytest.skip("не удалось создать junction/symlink в этом окружении")
    try:
        tree = library.files_tree()  # замкнутая ссылка не уводит ответ в бесконечность
        loop_node = next(child for child in tree.children if child.name == "loop")
        assert loop_node.children == []
    finally:
        os.rmdir(loop)


# --- Список на много документов: один опрос внешних изменений (NFR-PERF-04) ---


def test_list_documents_of_many_files_stays_fast(
    settings: SettingsStore, workspace: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    for number in range(300):
        (library.root / "images" / f"perf-{number:03d}.yaml").write_bytes(
            f"schema: 1\ntitle: Образ {number}\nversion: 1.0.0\nagent:\n  kind: shell\n".encode()
        )
    polls = 0
    real_poll = library.watcher.poll

    def counting_poll(*args: object, **kwargs: object) -> object:
        nonlocal polls
        polls += 1
        return real_poll(*args, **kwargs)

    monkeypatch.setattr(library.watcher, "poll", counting_poll)
    started = time.perf_counter()
    items = library.list_documents("image")
    elapsed = time.perf_counter() - started
    assert len(items) == 301
    # Один опрос на список, а не на каждый документ: до исправления список был
    # квадратичен (~300 опросов, ~5 с на 300 документов на свободной машине).
    assert polls == 1
    # Порог с запасом под нагруженную машину: линейный список идёт ~0,6 с.
    assert elapsed < 8.0, f"list_documents took {elapsed:.2f}s"


def test_list_documents_reports_external_change_once(
    settings: SettingsStore, workspace: Path
) -> None:
    """Единственный опрос на список не теряет событие внешнего изменения (10.7.5)."""
    service = LibraryService(settings)
    service.create_library(workspace / "demo")
    library = service.current()
    received: list[LibraryChange] = []
    service.set_change_handler(received.append)
    time.sleep(0.01)
    (library.root / "groups" / "external.yaml").write_bytes(
        "schema: 1\ntitle: Внешняя\nhosts:\n  - external.example.com\n".encode()
    )
    items = library.list_documents("group")
    assert [item.id for item in items] == ["external", "opencode"]
    assert len(received) == 1  # событие при списке не потерялось
    assert received[0].files == ["groups/external.yaml"]
    library.list_documents("group")  # повторный список без изменений молчит
    assert len(received) == 1
