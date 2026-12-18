"""Контракт маршрутов навыков: список, предпросмотр, операции и ошибки (T-3.7.1/2)."""

from __future__ import annotations

import threading
import time
from collections.abc import Sequence
from pathlib import Path
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.skills import build_skills_router
from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.skills import (
    ImportDirectory,
    ImportItem,
    SkillsImportPreview,
    SkillsListing,
)
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.skills.service import SkillsService

PREFIX = "/api/v1"


class StubSkills:
    """Клиент навыков в памяти для контрактных тестов."""

    def __init__(self) -> None:
        self.store: str | None = "C:/state/agent-skills"
        self.skills: list[str] = ["pdf"]
        self.add_calls: list[dict[str, Any]] = []
        self.import_calls: list[dict[str, Any]] = []
        self.update_calls: list[dict[str, Any]] = []
        self.remove_calls: list[dict[str, Any]] = []

    def list_skills(self, *, on_output: Any = None) -> SkillsListing:
        del on_output
        return SkillsListing(store=self.store, skills=list(self.skills))

    def preview_skills_import(self, *, on_output: Any = None) -> SkillsImportPreview:
        del on_output
        return SkillsImportPreview(
            directories=[
                ImportDirectory(path="/home/user/.agents/skills", found=True),
                ImportDirectory(path="/home/user/.cursor/skills", found=False),
            ],
            items=[ImportItem(name="example-skill-a", source="agents")],
            total=1,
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
        for name in names:
            if name not in self.skills:
                self.skills.append(name)
        return self.list_skills()

    def import_skills(self, *, force: bool = False, on_output: Any = None) -> SkillsListing:
        del on_output
        self.import_calls.append({"force": force})
        if "example-skill-a" not in self.skills:
            self.skills.append("example-skill-a")
        return self.list_skills()

    def update_skills(
        self,
        names: Sequence[str],
        *,
        on_output: Any = None,
        cancel: threading.Event | None = None,
    ) -> SkillsListing:
        del on_output, cancel
        self.update_calls.append({"names": list(names)})
        return self.list_skills()

    def remove_skill(self, name: str, *, on_output: Any = None) -> SkillsListing:
        del on_output
        self.remove_calls.append({"name": name})
        if name in self.skills:
            self.skills.remove(name)
        return self.list_skills()

    def cancel_active(self) -> int:
        return 0


class Harness:
    def __init__(self, tmp_path: Path, *, with_client: bool = True) -> None:
        data_dir = tmp_path / "data"
        self.stub = StubSkills() if with_client else None
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(data_dir),
            OperationHistory(data_dir),
            SecretScrubber(),
            cancel_grace=0.5,
        )
        client = cast(SbxApi, self.stub) if self.stub is not None else None
        service = SkillsService(client, self.engine)
        app = FastAPI()
        install_error_handlers(app)
        app.include_router(build_skills_router(service), prefix=PREFIX)
        self._client = TestClient(app)
        self.http: TestClient = self._client

    def __enter__(self) -> Harness:
        self.http = self._client.__enter__()
        return self

    def __exit__(self, *exc: object) -> None:
        self._client.__exit__(*exc)

    def wait(self, op_id: str, timeout: float = 5.0) -> Any:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            operation = self.engine.get(op_id)
            if operation is not None and operation.status in {
                OperationStatus.SUCCEEDED,
                OperationStatus.FAILED,
                OperationStatus.INTERRUPTED,
            }:
                return operation
            time.sleep(0.02)
        raise AssertionError("operation never reached a terminal state")


def test_list_and_preview_routes(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        listed = h.http.get(f"{PREFIX}/skills")
        assert listed.status_code == 200
        assert listed.json() == {
            "store": "C:/state/agent-skills",
            "skills": [{"name": "pdf"}],
            "experimental": True,
        }

        preview = h.http.post(f"{PREFIX}/skills/import/preview")
        assert preview.status_code == 200
        assert preview.json() == {
            "directories": [
                {"path": "/home/user/.agents/skills", "found": True},
                {"path": "/home/user/.cursor/skills", "found": False},
            ],
            "items": [{"name": "example-skill-a", "source": "agents"}],
            "total": 1,
        }


def test_import_route_returns_202_and_operation(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(f"{PREFIX}/skills/import", json={})
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "skills.import"
        assert body["title"] == {"code": "op.skills.import", "params": {}}
        done = h.wait(body["id"])
        assert done.status is OperationStatus.SUCCEEDED
        assert [step.id for step in done.steps] == ["import", "verify"]
        assert h.stub is not None and h.stub.import_calls == [{"force": False}]
        assert "example-skill-a" in h.stub.skills

        forced = h.http.post(f"{PREFIX}/skills/import", json={"force": True})
        assert forced.status_code == 202
        assert h.wait(forced.json()["id"]).status is OperationStatus.SUCCEEDED
        assert h.stub.import_calls[-1] == {"force": True}


def test_add_route_validates_repository_and_runs(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        invalid = h.http.post(
            f"{PREFIX}/skills/add",
            json={"repository": "not a repo"},
        )
        assert invalid.status_code == 409
        assert invalid.json()["error"]["code"] == "skills.repository_invalid"
        assert h.stub is not None and h.stub.add_calls == []

        valid = h.http.post(
            f"{PREFIX}/skills/add",
            json={
                "repository": "anthropics/skills",
                "skills": ["docx"],
                "force": True,
            },
        )
        assert valid.status_code == 202
        op = valid.json()
        assert op["type"] == "skills.add"
        assert op["object"] == "anthropics/skills"
        assert op["title"] == {
            "code": "op.skills.add",
            "params": {"repository": "anthropics/skills"},
        }
        done = h.wait(op["id"])
        assert done.status is OperationStatus.SUCCEEDED
        assert h.stub.add_calls == [
            {"repository": "anthropics/skills", "names": ["docx"], "force": True}
        ]
        assert "docx" in h.stub.skills


def test_update_and_remove_routes(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        named = h.http.post(
            f"{PREFIX}/skills/update",
            json={"skills": ["pdf"]},
        )
        assert named.status_code == 202
        body = named.json()
        assert body["type"] == "skills.update"
        assert body["title"] == {
            "code": "op.skills.update",
            "params": {"names": "pdf"},
        }
        assert h.wait(body["id"]).status is OperationStatus.SUCCEEDED
        assert h.stub is not None and h.stub.update_calls == [{"names": ["pdf"]}]

        every = h.http.post(f"{PREFIX}/skills/update", json={})
        assert every.status_code == 202
        assert every.json()["type"] == "skills.update"
        assert every.json()["title"] == {
            "code": "op.skills.update_all",
            "params": {},
        }
        assert h.wait(every.json()["id"]).status is OperationStatus.SUCCEEDED
        assert h.stub.update_calls[-1] == {"names": []}

        removed = h.http.delete(f"{PREFIX}/skills/pdf")
        assert removed.status_code == 202
        remove_body = removed.json()
        assert remove_body["type"] == "skills.remove"
        assert remove_body["title"] == {
            "code": "op.skills.remove",
            "params": {"name": "pdf"},
        }
        assert h.wait(remove_body["id"]).status is OperationStatus.SUCCEEDED
        assert h.stub.remove_calls == [{"name": "pdf"}]

        for bad in ("-bad", "a" * 101):
            response = h.http.delete(f"{PREFIX}/skills/{bad}")
            assert response.status_code == 404
            assert response.json()["error"]["code"] == "skills.not_found"


def test_routes_are_503_without_client(tmp_path: Path) -> None:
    with Harness(tmp_path, with_client=False) as h:
        response = h.http.get(f"{PREFIX}/skills")
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"

        response = h.http.post(f"{PREFIX}/skills/import/preview")
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"

        for path, payload in (
            (f"{PREFIX}/skills/import", {}),
            (f"{PREFIX}/skills/add", {"repository": "anthropics/skills"}),
            (f"{PREFIX}/skills/update", {}),
        ):
            response = h.http.post(path, json=payload)
            assert response.status_code == 503, path
            assert response.json()["error"]["code"] == "system.no_sbx"

        response = h.http.delete(f"{PREFIX}/skills/pdf")
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"
