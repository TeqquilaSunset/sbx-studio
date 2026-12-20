"""Контракт маршрутов глобальной политики: 202 и операция, 400/503, демо-отказ.

`POST /network/policy/mode` — операция `policy.init` (шаги check → reset → wait
→ init → verify); неизвестный режим — 400 `network.policy_mode_invalid` от
службы; без клиента `sbx` — 503 `system.no_sbx`. `POST /network/policy/refresh`
— операция `policy.refresh` (command → verify). На подделке демо-набора обе
операции отказывают `sbx.demo_no_record`: записей меняющих команд нет.
"""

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
from sbx_studio.app.network_part import build_network_part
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
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
PATCH_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE}


class Harness:
    """Каркас API с частью «Сеть» на подделке записей или без клиента `sbx`."""

    def __init__(self, tmp_path: Path, *, no_sbx: bool = False) -> None:
        data_dir = tmp_path / "data"
        data_dir.mkdir()
        scrubber = SecretScrubber()
        self.settings = SettingsStore(data_dir / "settings.json")
        self.library = LibraryService(self.settings)
        self.client: SbxApi | None = None if no_sbx else FakeSbx(RecordStore(FIXTURES))
        health = (
            HealthService(
                HealthDeps(
                    library=self.library,
                    data_dir=data_dir,
                    client=self.client,
                    disk_usage=lambda _path: (10, 1, 8),
                    which=lambda _name: None,
                )
            )
            if self.client is not None
            else None
        )
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(data_dir),
            OperationHistory(data_dir),
            scrubber,
        )
        part = build_network_part(
            client=self.client,
            engine=self.engine,
            library=self.library,
            settings=self.settings,
            health=health,
        )
        versioned = APIRouter()
        versioned.include_router(part.router, prefix=PREFIX)
        state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=data_dir),
            settings=self.settings,
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=data_dir / "webui",
        )
        self.http = TestClient(
            create_app(state, extra_routers=[versioned]),
            base_url=f"http://127.0.0.1:{PORT}",
        )

    def __enter__(self) -> Harness:
        self.http.__enter__()
        ticket = self.http.post(f"{PREFIX}/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
        exchanged = self.http.post(
            f"{PREFIX}/auth/session",
            json={"ticket": ticket},
            headers={STATE_HEADER: STATE_HEADER_VALUE},
        )
        assert exchanged.status_code == 204
        return self

    def __exit__(self, *exc: object) -> None:
        self.http.__exit__(*exc)

    def wait_operation(self, operation_id: str, timeout: float = 5.0) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            operation = self.engine.get(operation_id)
            if operation is not None and operation.status.value in {
                "succeeded",
                "failed",
                "interrupted",
            }:
                return operation.model_dump(mode="json", by_alias=True)
            time.sleep(0.02)
        raise AssertionError("operation never reached a terminal state")


def test_mode_route_submits_operation_with_five_steps(tmp_path: Path) -> None:
    """202 и операция `policy.init`: заголовок с режимом, очередь `policy`, шаги по ходу."""
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/network/policy/mode",
            json={"mode": "deny-all"},
            headers=PATCH_HEADERS,
        )
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "policy.init"
        assert body["queueClass"] == "policy"
        assert body["title"]["code"] == "op.policy.init"
        assert body["title"]["params"] == {"mode": "deny-all"}
        # На подделке демо-набора смена режима отказывает: записей нет (10.58);
        # шаги check и reset успевают открыться до отказа.
        done = h.wait_operation(body["id"])
        assert done["status"] == "failed"
        assert done["error"]["code"] == "sbx.demo_no_record"
        assert [step["id"] for step in done["steps"]] == ["check", "reset"]


def test_mode_route_rejects_unknown_mode_with_400(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/network/policy/mode",
            json={"mode": "permissive"},
            headers=PATCH_HEADERS,
        )
        assert response.status_code == 400
        assert response.json()["error"]["code"] == "network.policy_mode_invalid"
        assert response.json()["error"]["params"]["mode"] == "permissive"


def test_mode_route_requires_sbx_client(tmp_path: Path) -> None:
    with Harness(tmp_path, no_sbx=True) as h:
        response = h.http.post(
            f"{PREFIX}/network/policy/mode",
            json={"mode": "deny-all"},
            headers=PATCH_HEADERS,
        )
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"


def test_refresh_route_submits_operation_with_two_steps(tmp_path: Path) -> None:
    """202 и операция `policy.refresh`: шаги command → verify; демо-отказ без записей."""
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/network/policy/refresh",
            headers=PATCH_HEADERS,
        )
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "policy.refresh"
        assert body["queueClass"] == "policy"
        assert body["title"]["code"] == "op.policy.refresh"
        done = h.wait_operation(body["id"])
        assert done["status"] == "failed"
        assert done["error"]["code"] == "sbx.demo_no_record"
        assert [step["id"] for step in done["steps"]] == ["command"]


def test_refresh_route_requires_sbx_client(tmp_path: Path) -> None:
    with Harness(tmp_path, no_sbx=True) as h:
        response = h.http.post(f"{PREFIX}/network/policy/refresh", headers=PATCH_HEADERS)
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"
