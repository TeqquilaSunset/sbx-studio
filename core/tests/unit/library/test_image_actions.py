"""Действия с образом: состояние, дублирование, переименование, удаление (T-3.9.2…5)."""

from __future__ import annotations

import hashlib
import logging
import shutil
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.library.image_actions import ImageActions
from sbx_studio.library.models import Image
from sbx_studio.library.service import LibraryService
from sbx_studio.pipeline.models import BuildReport
from sbx_studio.render.ports import CertificateSource, GroupSource, ProviderSource
from sbx_studio.render.sources import SourceInputs, hash_model, source_inputs
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.store.settings import SettingsStore


def make_library(tmp_path: Path) -> LibraryService:
    service = LibraryService(SettingsStore(tmp_path / "settings.json"))
    service.create_library(tmp_path / "lib", "Тест")
    bound = service.current()
    bound.write_document(
        "image",
        "demo",
        {
            "schema": 1,
            "title": "Demo",
            "version": "1.0.0",
            "agent": {"kind": "shell"},
            "network": {"groups": ["opencode"]},
        },
        None,
    )
    return service


def current_inputs(library: LibraryService, name: str) -> SourceInputs:
    bound = library.current()
    image = cast(Image, bound.read_document("image", name).model)
    groups = [
        GroupSource(group_id, bound.read_document("group", group_id).model)
        for group_id in image.network.groups
    ]
    provider: ProviderSource | None = None
    if image.provider:
        provider = ProviderSource(
            image.provider, bound.read_document("provider", image.provider).model
        )
    certificates = [
        CertificateSource(cert, hashlib.sha256(bound.read_certificate(cert)).hexdigest())
        for cert in image.certificates
    ]
    return source_inputs(image=image, groups=groups, provider=provider, certificates=certificates)


def make_report(
    *,
    image: str = "demo",
    version: str = "1.0.0",
    inputs: SourceInputs | None = None,
    template: str | None = "docker.io/library/demo:1.0.0",
) -> BuildReport:
    return BuildReport(
        image=image,
        version=version,
        built_at=datetime(2026, 12, 16, 10, 0, 0, tzinfo=UTC),
        operation_id="op_abcdef0123456789",
        duration_sec=12.5,
        kit_tag="kit-abcdef012345",
        template=template,
        checks=[],
        passed=0,
        failed=0,
        skipped=0,
        sandbox="sbxstudio-build-demo-456789",
        source_inputs=inputs,
    )


type BatchReferences = Callable[
    [Sequence[tuple[str, str]]],
    dict[tuple[str, str], tuple[list[str], list[str]]],
]


class Harness:
    """ImageActions с подменяемыми ссылками, отчётом и адаптерами."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        batch_references: BatchReferences | None = None,
    ) -> None:
        self.library = make_library(tmp_path)
        self.root = self.library.current().root
        self.reports: dict[str, BuildReport] = {}
        self.profiles: list[str] = []
        self.sandboxes: list[str] = []
        self.templates: list[str] = []
        self.dist_dir = self.root / ".studio" / "dist"
        self.profile_calls: list[tuple[str, str]] = []
        self.tar_calls: list[tuple[str, str]] = []
        self.sandbox_calls: list[tuple[str, str]] = []
        self.template_calls: list[tuple[str, str]] = []
        self.batch_calls: list[list[tuple[str, str]]] = []
        self.tar_failure: Exception | None = None
        self.inputs_error: Exception | None = None
        self.actions = ImageActions(
            self.library,
            current_inputs=self._current_inputs,
            report_reader=lambda name: self.reports.get(name),
            profiles_using=lambda name: list(self.profiles),
            sandboxes_using=self._sandboxes_using,
            templates_using=self._templates_using,
            dist_dir=lambda: self.dist_dir,
            rename_profile_image=self.rename_profile_image,
            rename_tars=self.rename_tars,
            batch_references=(self._batch_references if batch_references is not None else None),
        )
        self._batch = batch_references

    def _current_inputs(self, name: str) -> SourceInputs:
        if self.inputs_error is not None:
            raise self.inputs_error
        return current_inputs(self.library, name)

    def _sandboxes_using(self, name: str, version: str) -> list[str]:
        self.sandbox_calls.append((name, version))
        return list(self.sandboxes)

    def _templates_using(self, name: str, version: str) -> list[str]:
        self.template_calls.append((name, version))
        return list(self.templates)

    def _batch_references(
        self, pairs: Sequence[tuple[str, str]]
    ) -> dict[tuple[str, str], tuple[list[str], list[str]]]:
        recorded = list(pairs)
        self.batch_calls.append(recorded)
        assert self._batch is not None
        return self._batch(recorded)

    def rename_profile_image(self, old: str, new: str) -> int:
        self.profile_calls.append((old, new))
        return len(self.profiles)

    def rename_tars(self, old: str, new: str) -> list[tuple[Path, Path]]:
        self.tar_calls.append((old, new))
        if self.tar_failure is not None:
            raise self.tar_failure
        return []

    def add_tar(self, name: str) -> Path:
        self.dist_dir.mkdir(parents=True, exist_ok=True)
        path = self.dist_dir / name
        path.write_bytes(b"tar")
        return path


@pytest.fixture()
def harness(tmp_path: Path) -> Harness:
    return Harness(tmp_path)


# --- состояние ---------------------------------------------------------------


def test_state_built_not_outdated_and_outdated_after_document_change(
    harness: Harness,
) -> None:
    inputs = current_inputs(harness.library, "demo")
    harness.reports["demo"] = make_report(inputs=inputs)

    state = harness.actions.state("demo")

    assert state.id == "demo" and state.version == "1.0.0"
    assert state.built is True and state.outdated is False
    assert state.changed_inputs == []
    assert state.last_built_at == "2026-12-16T10:00:00.000Z"
    assert state.report is not None and state.report.source_inputs == inputs

    bound = harness.library.current()
    document = bound.read_document("image", "demo")
    data = document.document_json()
    data["title"] = "Demo переименованная"
    bound.write_document("image", "demo", data, document.hash)

    changed = harness.actions.state("demo")
    assert changed.outdated is True
    assert changed.changed_inputs == ["image"]


def test_state_group_change_reports_group_name(harness: Harness) -> None:
    inputs = current_inputs(harness.library, "demo")
    harness.reports["demo"] = make_report(inputs=inputs)
    bound = harness.library.current()
    group = bound.read_document("group", "opencode")
    group_data = group.document_json()
    group_data["title"] = "OpenCode обновлённая"
    bound.write_document("group", "opencode", group_data, group.hash)

    state = harness.actions.state("demo")

    assert state.outdated is True
    assert state.changed_inputs == ["group.opencode"]


def test_state_old_report_without_source_inputs_is_not_outdated(harness: Harness) -> None:
    harness.reports["demo"] = make_report(inputs=None)

    state = harness.actions.state("demo")

    assert state.built is True
    assert state.outdated is False
    assert state.changed_inputs == []


def test_state_detects_provider_and_certificate_changes(harness: Harness) -> None:
    current = current_inputs(harness.library, "demo")
    previous = current.model_copy(
        update={
            "provider": {"name": "old-provider", "sha256": "a" * 64},
            "certificates": {"old-ca": "b" * 64},
        }
    )
    harness.reports["demo"] = make_report(inputs=previous)

    state = harness.actions.state("demo")

    assert state.outdated is True
    assert "provider" in state.changed_inputs
    assert "certificate.old-ca" in state.changed_inputs


def test_state_references_and_states_list(harness: Harness) -> None:
    harness.profiles = ["p1"]
    harness.sandboxes = ["sbx-one"]
    harness.templates = ["docker.io/library/demo:1.0.0"]
    harness.add_tar("demo-1.0.0.tar")
    harness.add_tar("other-1.0.0.tar")
    passport_tar = harness.add_tar("custom.tar")
    passport_tar.with_name("custom.txt").write_text(
        '{"image": "demo", "version": "1.0.0"}', encoding="utf-8"
    )

    state = harness.actions.state("demo")

    assert state.references.profiles == ["p1"]
    assert state.references.sandboxes == ["sbx-one"]
    assert state.references.templates == ["docker.io/library/demo:1.0.0"]
    assert state.references.tars == ["custom.tar", "demo-1.0.0.tar"]

    states = harness.actions.states()
    assert [item.id for item in states] == ["demo", "opencode"]


def test_states_uses_batch_references_once_without_single_calls(tmp_path: Path) -> None:
    def batch(
        pairs: Sequence[tuple[str, str]],
    ) -> dict[tuple[str, str], tuple[list[str], list[str]]]:
        return {
            pair: ([f"template-{pair[0]}"], [f"sandbox-{pair[0]}"])
            for pair in pairs
            if pair[0] == "demo"
        }

    harness = Harness(tmp_path, batch_references=batch)
    harness.profiles = ["p1"]
    harness.add_tar("demo-1.0.0.tar")

    states = harness.actions.states()

    assert harness.batch_calls == [[("demo", "1.0.0"), ("opencode", states[1].version)]]
    assert harness.sandbox_calls == []
    assert harness.template_calls == []
    assert [item.id for item in states] == ["demo", "opencode"]
    assert states[0].references.templates == ["template-demo"]
    assert states[0].references.sandboxes == ["sandbox-demo"]
    assert states[0].references.profiles == ["p1"]
    assert states[0].references.tars == ["demo-1.0.0.tar"]
    # Пары без результата пакетного снимка получают пустые списки.
    assert states[1].references.templates == []
    assert states[1].references.sandboxes == []


def test_states_without_batch_calls_singles_per_image(harness: Harness) -> None:
    harness.sandboxes = ["sbx-one"]
    harness.templates = ["docker.io/library/demo:1.0.0"]

    states = harness.actions.states()

    assert len(states) == 2
    assert len(harness.sandbox_calls) == 2
    assert len(harness.template_calls) == 2
    assert harness.sandbox_calls[0] == ("demo", "1.0.0")
    assert harness.batch_calls == []


def test_state_missing_image_is_not_found(harness: Harness) -> None:
    with pytest.raises(CodeError) as caught:
        harness.actions.state("ghost")
    assert caught.value.body.code == "render.image_not_found"


# --- дублирование ------------------------------------------------------------


def test_duplicate_copies_document_without_build_directory(harness: Harness) -> None:
    kit = harness.root / ".studio" / "images" / "demo" / "kit"
    kit.mkdir(parents=True)
    (kit / "kit.yaml").write_text("# kit\n", encoding="utf-8")

    saved = harness.actions.duplicate("demo", "copy", "Копия")

    assert saved.model.title == "Копия"
    assert saved.model.version == "1.0.0"
    assert (harness.root / "images" / "copy.yaml").is_file()
    assert not (harness.root / ".studio" / "images" / "copy").exists()
    assert saved.warnings == []

    same_title = harness.actions.duplicate("demo", "copy2", None)
    assert same_title.model.title == "Demo"


def test_duplicate_preserves_source_comments_and_changes_title(harness: Harness) -> None:
    original = (harness.root / "images" / "opencode.yaml").read_text(encoding="utf-8")

    saved = harness.actions.duplicate("opencode", "copy", "Копия")

    copied = (harness.root / "images" / "copy.yaml").read_text(encoding="utf-8")
    assert "# Образ с агентом OpenCode" in copied
    assert 'title: "Копия"' in copied
    assert 'title: "OpenCode"' not in copied
    assert (harness.root / "images" / "opencode.yaml").read_text(encoding="utf-8") == original
    assert saved.model.title == "Копия"
    assert saved.warnings == []


def test_duplicate_without_title_keeps_source_bytes(harness: Harness) -> None:
    original = (harness.root / "images" / "opencode.yaml").read_text(encoding="utf-8")

    saved = harness.actions.duplicate("opencode", "copy", None)

    assert (harness.root / "images" / "copy.yaml").read_text(encoding="utf-8") == original
    assert saved.model.title == "OpenCode"
    assert saved.warnings == []


def test_duplicate_outside_round_trip_warns_comments_lost(harness: Harness) -> None:
    path = harness.root / "images" / "opencode.yaml"
    text = path.read_text(encoding="utf-8")
    outside = text.replace('version: "0.1.0"', 'version: "0.1.0"\ninstructions: null')
    path.write_text(outside, "utf-8")

    saved = harness.actions.duplicate("opencode", "copy", None)

    assert (harness.root / "images" / "copy.yaml").is_file()
    assert saved.model.title == "OpenCode"
    assert [issue.code for issue in saved.warnings] == ["library.comments_lost"]
    assert saved.warnings[0].params == {"name": "copy"}
    assert "instructions" not in (harness.root / "images" / "copy.yaml").read_text("utf-8")


def test_duplicate_errors(harness: Harness) -> None:
    with pytest.raises(CodeError) as caught:
        harness.actions.duplicate("ghost", "copy", None)
    assert caught.value.body.code == "render.image_not_found"

    with pytest.raises(CodeError) as caught:
        harness.actions.duplicate("demo", "bad_name", None)
    assert caught.value.body.code == "image.name_invalid"

    with pytest.raises(CodeError) as caught:
        harness.actions.duplicate("demo", "opencode", None)
    assert caught.value.body.code == "image.already_exists"


# --- переименование ----------------------------------------------------------


def test_rename_moves_file_directory_and_calls_adapters(harness: Harness) -> None:
    kit = harness.root / ".studio" / "images" / "demo" / "kit"
    kit.mkdir(parents=True)
    (kit / "kit.yaml").write_text("# kit\n", encoding="utf-8")

    saved = harness.actions.rename("demo", "renamed")

    assert saved.model.title == "Demo"
    assert not (harness.root / "images" / "demo.yaml").exists()
    assert (harness.root / "images" / "renamed.yaml").is_file()
    assert not (harness.root / ".studio" / "images" / "demo").exists()
    assert (harness.root / ".studio" / "images" / "renamed" / "kit" / "kit.yaml").read_text(
        encoding="utf-8"
    ) == "# kit\n"
    assert harness.profile_calls == [("demo", "renamed")]
    assert harness.tar_calls == [("demo", "renamed")]


def test_rename_preserves_source_comments(harness: Harness) -> None:
    original = (harness.root / "images" / "opencode.yaml").read_text(encoding="utf-8")

    saved = harness.actions.rename("opencode", "renamed")

    renamed = (harness.root / "images" / "renamed.yaml").read_text(encoding="utf-8")
    assert "# Образ с агентом OpenCode" in renamed
    assert renamed == original
    assert not (harness.root / "images" / "opencode.yaml").exists()
    assert saved.model.title == "OpenCode"
    assert saved.warnings == []


def test_rename_outside_round_trip_warns_comments_lost(harness: Harness) -> None:
    path = harness.root / "images" / "opencode.yaml"
    text = path.read_text(encoding="utf-8")
    outside = text.replace('version: "0.1.0"', 'version: "0.1.0"\ninstructions: null')
    path.write_text(outside, "utf-8")

    saved = harness.actions.rename("opencode", "renamed")

    assert (harness.root / "images" / "renamed.yaml").is_file()
    assert not (harness.root / "images" / "opencode.yaml").exists()
    assert [issue.code for issue in saved.warnings] == ["library.comments_lost"]
    assert saved.warnings[0].params == {"name": "renamed"}


def test_rename_rolls_back_on_failure(harness: Harness) -> None:
    kit = harness.root / ".studio" / "images" / "demo" / "kit"
    kit.mkdir(parents=True)
    (kit / "kit.yaml").write_text("# kit\n", encoding="utf-8")
    harness.tar_failure = OSError("tar is locked")

    with pytest.raises(CodeError) as caught:
        harness.actions.rename("demo", "renamed")

    error = caught.value.body
    assert error.code == "image.rename_failed"
    assert error.params == {"name": "demo", "new": "renamed"}
    assert "tar is locked" in error.technical
    # Новый документ убран, каталог возвращён, ссылки профилей возвращены.
    assert (harness.root / "images" / "demo.yaml").is_file()
    assert not (harness.root / "images" / "renamed.yaml").exists()
    assert (kit / "kit.yaml").is_file()
    assert not (harness.root / ".studio" / "images" / "renamed").exists()
    assert harness.profile_calls == [("demo", "renamed"), ("renamed", "demo")]
    assert harness.tar_calls == [("demo", "renamed"), ("renamed", "demo")]


def test_rename_validates_source_and_target(harness: Harness) -> None:
    with pytest.raises(CodeError) as caught:
        harness.actions.rename("ghost", "renamed")
    assert caught.value.body.code == "render.image_not_found"
    with pytest.raises(CodeError) as caught:
        harness.actions.rename("demo", "x")
    assert caught.value.body.code == "image.name_invalid"
    with pytest.raises(CodeError) as caught:
        harness.actions.rename("demo", "opencode")
    assert caught.value.body.code == "image.already_exists"


# --- удаление ----------------------------------------------------------------


def test_delete_blocked_by_profiles_and_sandboxes(harness: Harness) -> None:
    harness.profiles = ["p1", "p2"]
    harness.sandboxes = ["sbx-one"]

    with pytest.raises(CodeError) as caught:
        harness.actions.delete("demo")

    body = caught.value.body
    assert body.code == "image.in_use"
    assert body.params == {"name": "demo", "profiles": 2, "sandboxes": 1}
    assert body.hints == ["image.hint.in_use"]
    assert [(item.code, item.params) for item in body.details] == [
        ("image.in_use.profile", {"name": "p1"}),
        ("image.in_use.profile", {"name": "p2"}),
        ("image.in_use.sandbox", {"name": "sbx-one"}),
    ]
    assert (harness.root / "images" / "demo.yaml").is_file()


def test_delete_with_confirmation_removes_referenced_image(harness: Harness) -> None:
    harness.profiles = ["p1"]
    harness.sandboxes = ["sbx-one"]

    harness.actions.delete("demo", confirm_references=True)

    assert not (harness.root / "images" / "demo.yaml").exists()
    assert harness.profiles == ["p1"]


def test_delete_unreferenced_image_needs_no_confirmation(harness: Harness) -> None:
    harness.actions.delete("demo")

    assert not (harness.root / "images" / "demo.yaml").exists()


def test_delete_removes_document_and_build_directory(harness: Harness) -> None:
    kit = harness.root / ".studio" / "images" / "demo" / "kit"
    kit.mkdir(parents=True)
    (kit / "kit.yaml").write_text("# kit\n", encoding="utf-8")

    harness.actions.delete("demo")

    assert not (harness.root / "images" / "demo.yaml").exists()
    assert not (harness.root / ".studio" / "images" / "demo").exists()
    with pytest.raises(CodeError) as caught:
        harness.actions.state("demo")
    assert caught.value.body.code == "render.image_not_found"


def test_delete_failure_is_coded(harness: Harness, monkeypatch: pytest.MonkeyPatch) -> None:
    kit = harness.root / ".studio" / "images" / "demo" / "kit"
    kit.mkdir(parents=True)

    def fail_rmtree(path: object, *args: object, **kwargs: object) -> None:
        raise OSError("directory is busy")

    monkeypatch.setattr(shutil, "rmtree", fail_rmtree)

    with pytest.raises(CodeError) as caught:
        harness.actions.delete("demo")
    assert caught.value.body.code == "image.delete_failed"
    assert caught.value.body.params == {"name": "demo"}
    assert (harness.root / "images" / "demo.yaml").is_file()


# --- расхождение состава (divergence) ----------------------------------------


def test_divergence_false_without_report_or_source_inputs(harness: Harness) -> None:
    assert harness.actions.divergence("demo") == (False, [])

    harness.reports["demo"] = make_report(inputs=None)
    assert harness.actions.divergence("demo") == (False, [])

    harness.reports["demo"] = make_report(inputs=current_inputs(harness.library, "demo"))
    assert harness.actions.divergence("demo") == (False, [])


def test_divergence_reports_changed_inputs_like_state(harness: Harness) -> None:
    inputs = current_inputs(harness.library, "demo")
    harness.reports["demo"] = make_report(inputs=inputs)

    bound = harness.library.current()
    document = bound.read_document("image", "demo")
    data = document.document_json()
    data["title"] = "Demo переименованная"
    bound.write_document("image", "demo", data, document.hash)

    assert harness.actions.divergence("demo") == (True, ["image"])
    state = harness.actions.state("demo")
    assert state.outdated is True
    assert state.changed_inputs == ["image"]

    group = bound.read_document("group", "opencode")
    group_data = group.document_json()
    group_data["title"] = "OpenCode обновлённая"
    bound.write_document("group", "opencode", group_data, group.hash)

    assert harness.actions.divergence("demo") == (True, ["image", "group.opencode"])
    assert harness.actions.state("demo").outdated is True
    assert harness.actions.state("demo").changed_inputs == ["image", "group.opencode"]


def test_divergence_unavailable_inputs_is_not_changed_with_warning(
    harness: Harness, caplog: pytest.LogCaptureFixture
) -> None:
    inputs = current_inputs(harness.library, "demo")
    harness.reports["demo"] = make_report(inputs=inputs)
    harness.inputs_error = CodeError(ErrorBody(code="render.source_failed"))

    with caplog.at_level(logging.WARNING, logger="sbx_studio.library.image_actions"):
        assert harness.actions.divergence("demo") == (False, [])
        state = harness.actions.state("demo")

    assert state.outdated is False
    assert state.changed_inputs == []
    assert any(
        "source inputs of image demo are unavailable: render.source_failed" in record.getMessage()
        for record in caplog.records
    )

    caplog.clear()
    harness.inputs_error = RuntimeError("hash failed")
    with caplog.at_level(logging.WARNING, logger="sbx_studio.library.image_actions"):
        assert harness.actions.divergence("demo") == (False, [])
        state = harness.actions.state("demo")
    assert state.outdated is False
    assert state.changed_inputs == []
    assert any(
        "source inputs of image demo are unavailable: RuntimeError" in record.getMessage()
        for record in caplog.records
    )


def test_state_hash_equality_uses_render_hash() -> None:
    # Дополнительная проверка: хеш документа образа — тот же, что у рендера.
    image = Image.model_validate(
        {
            "schema_version": 1,
            "title": "Demo",
            "version": "1.0.0",
            "agent": {"kind": "shell"},
        }
    )
    sources = source_inputs(image=image, groups=[], provider=None, certificates=[])
    assert sources.image == hash_model(image)
    assert sources.groups == {} and sources.provider is None and sources.certificates == {}
