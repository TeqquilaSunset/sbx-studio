"""Служба навыков: модели, проверки адреса и имени, подача операций (T-3.7.1)."""

from __future__ import annotations

import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.skills import (
    ImportDirectory,
    ImportItem,
    SkillsImportPreview,
    SkillsListing,
)
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.skills.service import (
    SkillsService,
    repository_valid,
    validate_repository,
    validate_skill_name,
)


class StubSkills:
    """Клиент навыков в памяти: список, предпросмотр и вызовы команд."""

    def __init__(self) -> None:
        self.store: str | None = "C:/state/agent-skills"
        self.skills: list[str] = ["pdf"]
        self.directories = [
            ImportDirectory(path="/home/user/.agents/skills", found=True),
            ImportDirectory(path="/home/user/.claude/skills", found=False),
        ]
        self.items = [ImportItem(name="example-skill-a", source="agents")]
        self.total = 1
        self.list_calls = 0
        self.preview_calls = 0
        self.add_calls: list[dict[str, Any]] = []
        self.import_calls: list[dict[str, Any]] = []
        self.update_calls: list[dict[str, Any]] = []
        self.remove_calls: list[dict[str, Any]] = []
        self.skip_add = False
        self.skip_import = False
        self.skip_update = False
        self.skip_remove = False

    def _listing(self) -> SkillsListing:
        return SkillsListing(store=self.store, skills=list(self.skills))

    def list_skills(self, *, on_output: Any = None) -> SkillsListing:
        del on_output
        self.list_calls += 1
        return self._listing()

    def preview_skills_import(self, *, on_output: Any = None) -> SkillsImportPreview:
        del on_output
        self.preview_calls += 1
        return SkillsImportPreview(
            directories=[item.model_copy() for item in self.directories],
            items=[item.model_copy() for item in self.items],
            total=self.total,
        )

    def add_skills(
        self,
        repository: str,
        names: Sequence[str],
        *,
        force: bool = False,
        on_output: Any = None,
        cancel: threading.Event | None = None,
    ) -> SkillsListing:
        del on_output, cancel
        self.add_calls.append({"repository": repository, "names": list(names), "force": force})
        if not self.skip_add:
            for name in names:
                if name not in self.skills:
                    self.skills.append(name)
        return self._listing()

    def import_skills(self, *, force: bool = False, on_output: Any = None) -> SkillsListing:
        del on_output
        self.import_calls.append({"force": force})
        if not self.skip_import:
            for item in self.items:
                if item.name not in self.skills:
                    self.skills.append(item.name)
        return self._listing()

    def update_skills(
        self,
        names: Sequence[str],
        *,
        on_output: Any = None,
        cancel: threading.Event | None = None,
    ) -> SkillsListing:
        del on_output, cancel
        self.update_calls.append({"names": list(names)})
        if self.skip_update:
            for name in names:
                if name in self.skills:
                    self.skills.remove(name)
        return self._listing()

    def remove_skill(self, name: str, *, on_output: Any = None) -> SkillsListing:
        del on_output
        self.remove_calls.append({"name": name})
        if not self.skip_remove and name in self.skills:
            self.skills.remove(name)
        return self._listing()

    def cancel_active(self) -> int:
        return 0


def _service(
    tmp_path: Path, client: StubSkills | None, *, client_present: bool = True
) -> tuple[SkillsService, OperationEngine, StubSkills | None]:
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )
    api = cast(SbxApi, client) if client_present and client is not None else None
    return SkillsService(api, engine), engine, client


def test_repository_validation() -> None:
    for value in (
        "anthropics/skills",
        "owner/repo.name",
        "https://github.com/anthropics/skills",
        "https://git.example.local:8443/team/repo.git",
    ):
        assert repository_valid(value), value
        assert validate_repository(f"  {value}  ") == value
    for value in (
        "",
        "   ",
        "skills",
        "http://github.com/anthropics/skills",
        "ftp://example.com/repo",
        "git@github.com:anthropics/skills.git",
        "owner/repo/extra",
        "https://github.com/",
        "https://github.com/a b",
    ):
        assert not repository_valid(value), value
        with pytest.raises(CodeError) as error:
            validate_repository(value)
        assert error.value.body.code == "skills.repository_invalid"


def test_skill_name_validation() -> None:
    for value in ("pdf", "a", "A1-b2.c3_d", "a" * 100):
        validate_skill_name(value)
    for value in ("", "-bad", "_bad", "bad/name", "bad name", "a" * 101):
        with pytest.raises(CodeError) as error:
            validate_skill_name(value)
        assert error.value.body.code == "skills.not_found"


def test_service_without_client_reports_no_sbx(tmp_path: Path) -> None:
    service, _engine, _ = _service(tmp_path, None, client_present=False)
    calls: list[Any] = [
        lambda: service.listing(),
        lambda: service.preview(),
        lambda: service.submit_add("anthropics/skills", [], False),
        lambda: service.submit_import(False),
        lambda: service.submit_update([]),
        lambda: service.submit_remove("pdf"),
    ]
    for call in calls:
        with pytest.raises(CodeError) as error:
            call()
        assert error.value.body.code == "system.no_sbx"


def test_listing_and_preview_map_models(tmp_path: Path) -> None:
    client = StubSkills()
    service, _engine, _ = _service(tmp_path, client)

    view = service.listing()
    assert view.store == "C:/state/agent-skills"
    assert [item.name for item in view.skills] == ["pdf"]
    assert view.experimental is True

    preview = service.preview()
    assert preview.total == 1
    assert [(item.path, item.found) for item in preview.directories] == [
        ("/home/user/.agents/skills", True),
        ("/home/user/.claude/skills", False),
    ]
    assert [(item.name, item.source) for item in preview.items] == [("example-skill-a", "agents")]


def test_submit_add_validates_and_submits(tmp_path: Path) -> None:
    client = StubSkills()
    service, _engine, _ = _service(tmp_path, client)

    op = service.submit_add("  anthropics/skills ", [" pdf ", "", "docx"], force=True)
    assert op.type == "skills.add"
    assert op.object == "anthropics/skills"
    assert op.title.code == "op.skills.add"
    assert op.title.params == {"repository": "anthropics/skills"}
    assert op.cancellable is True

    with pytest.raises(CodeError) as error:
        service.submit_add("not a repo", ["pdf"], False)
    assert error.value.body.code == "skills.repository_invalid"


def test_submit_import_update_remove_validation(tmp_path: Path) -> None:
    client = StubSkills()
    service, _engine, _ = _service(tmp_path, client)

    imported = service.submit_import(True)
    assert imported.type == "skills.import"
    assert imported.title.code == "op.skills.import"

    updated = service.submit_update(["pdf", "docx"])
    assert updated.type == "skills.update"
    assert updated.queue_class == "skills"
    assert updated.title.code == "op.skills.update"
    assert updated.title.params == {"names": "pdf, docx"}

    updated_all = service.submit_update([])
    assert updated_all.type == "skills.update"
    assert updated_all.title.code == "op.skills.update_all"
    assert updated_all.title.params == {}

    removed = service.submit_remove("pdf")
    assert removed.type == "skills.remove"
    assert removed.object == "pdf"
    assert removed.title.params == {"name": "pdf"}

    with pytest.raises(CodeError) as error:
        service.submit_remove("bad/name")
    assert error.value.body.code == "skills.not_found"

    for bad_name in ("--help", "bad/name", "bad name"):
        with pytest.raises(CodeError) as update_error:
            service.submit_update(["pdf", bad_name])
        assert update_error.value.body.code == "skills.not_found"
        assert update_error.value.body.params == {"name": bad_name}
