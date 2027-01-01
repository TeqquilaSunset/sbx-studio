"""Контракт маршрутов шага SSH мастера: 202, шаги операции, факт configured, 503."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.onboarding_part import build_onboarding_part
from sbx_studio.app.state import AppState
from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"
BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


class Harness:
    """Каркас API и часть мастера первого запуска на заглушке."""

    def __init__(self, tmp_path: Path, *, no_sbx: bool = False) -> None:
        self.data_dir = tmp_path / "data"
        scrubber = SecretScrubber()
        self.settings = SettingsStore(self.data_dir / "settings.json")
        # Проверки шага SSH — полный режим: чистая установка включает режим сотрудника.
        self.settings.update(lambda data: setattr(data, "simple_interface", False))
        self.library = LibraryService(self.settings)
        self.client: SbxApi | None = None if no_sbx else FakeSbx(RecordStore(FIXTURES))
        self.health = HealthService(
            HealthDeps(
                library=self.library,
                data_dir=self.data_dir,
                client=self.client,
                client_path="C:/tools/sbx.exe",
                disk_usage=lambda _path: (100, 10, 50 * 1024**3),
                which=lambda _name: None,
            )
        )
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(self.data_dir),
            OperationHistory(self.data_dir),
            scrubber,
        )
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=self.data_dir, port=PORT),
            settings=self.settings,
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=self.data_dir / "webui",
        )
        part = build_onboarding_part(
            settings=self.settings,
            health=self.health,
            library=self.library,
            client=self.client,
            engine=self.engine,
        )
        versioned = APIRouter()
        versioned.include_router(part.router, prefix=PREFIX)
        self._client = TestClient(
            create_app(self.state, extra_routers=[versioned]),
            base_url=f"http://127.0.0.1:{PORT}",
        )
        self.http: TestClient = self._client

    def __enter__(self) -> Harness:
        self.http = self._client.__enter__()
        ticket = self.http.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()[
            "ticket"
        ]
        exchanged = self.http.post(
            f"{PREFIX}/auth/session",
            json={"ticket": ticket},
            headers=STATE_HEADER_ONLY,
        )
        assert exchanged.status_code == 204
        return self

    def __exit__(self, *exc: object) -> None:
        self._client.__exit__(*exc)

    def wait_operation(self, operation_id: str, timeout: float = 5.0) -> Any:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            operation = self.engine.get(operation_id)
            if operation is not None and operation.status.value in {
                "succeeded",
                "failed",
                "interrupted",
            }:
                return operation
            time.sleep(0.02)
        raise AssertionError("operation never reached a terminal state")


def _ssh_step(view: dict[str, Any]) -> dict[str, Any]:
    return next(step for step in view["steps"] if step["id"] == "ssh")


def test_ssh_setup_route_runs_operation_and_marks_configured(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(f"{PREFIX}/onboarding/ssh", headers=STATE_HEADER_ONLY)
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "system.ssh_setup"
        assert body["queueClass"] == "settings"
        assert body["title"] == {"code": "op.system.ssh_setup", "params": {}}
        done = h.wait_operation(body["id"])
        assert done.status.value == "succeeded"
        assert [step.id for step in done.steps] == ["setup", "verify"]

        view = h.http.get(f"{PREFIX}/onboarding").json()
        assert [step["id"] for step in view["steps"]][:5] == [
            "sbx",
            "install",
            "login",
            "ssh",
            "policy",
        ]
        assert _ssh_step(view)["data"] == {"configured": True}


def test_ssh_remove_route_runs_operation_and_clears_configured(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(f"{PREFIX}/onboarding/ssh/remove", headers=STATE_HEADER_ONLY)
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "system.ssh_remove"
        assert body["queueClass"] == "settings"
        assert body["title"] == {"code": "op.system.ssh_remove", "params": {}}
        done = h.wait_operation(body["id"])
        assert done.status.value == "succeeded"
        assert [step.id for step in done.steps] == ["remove", "verify"]

        view = h.http.get(f"{PREFIX}/onboarding").json()
        assert _ssh_step(view)["data"] == {"configured": False}


def test_ssh_step_status_is_persisted_like_other_steps(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        for step_id in ("sbx", "install", "login"):
            done = h.http.post(
                f"{PREFIX}/onboarding/steps/{step_id}",
                json={"status": "done"},
                headers=STATE_HEADER_ONLY,
            )
            assert done.status_code == 200
        response = h.http.post(
            f"{PREFIX}/onboarding/steps/ssh",
            json={"status": "skipped"},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 200
        body = response.json()
        assert body["state"]["steps"]["ssh"]["status"] == "skipped"
        assert body["nextStep"] == "policy"


def test_ssh_routes_without_sbx_are_503(tmp_path: Path) -> None:
    with Harness(tmp_path, no_sbx=True) as h:
        for path in ("/onboarding/ssh", "/onboarding/ssh/remove"):
            response = h.http.post(f"{PREFIX}{path}", headers=STATE_HEADER_ONLY)
            assert response.status_code == 503, path
            assert response.json()["error"]["code"] == "system.no_sbx"
