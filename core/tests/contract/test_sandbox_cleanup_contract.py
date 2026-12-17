"""Контрактные тесты маршрутов очистки остановленных песочниц (T-3.9.10)."""

from __future__ import annotations

from pathlib import Path
from typing import cast

from fastapi import APIRouter
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.sandboxes import build_sandboxes_router
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sandboxes.operations import SYSTEM_SANDBOX_NAME
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxInfo, SandboxSummary
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


class StubClient:
    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}

    def add(self, name: str, *, state: str = "stopped", agent: str = "shell") -> None:
        self.infos[name] = SandboxInfo(name=name, agent=agent, state=state, image="img:1")

    def list_sandboxes(self, *, on_output: object = None) -> list[SandboxSummary]:
        del on_output
        return [
            SandboxSummary(name=info.name, agent=info.agent, status=info.state)
            for info in self.infos.values()
        ]

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        info = self.infos.get(name)
        if info is None:
            raise SbxError(
                "sbx.command_failed",
                {"exitCode": 1},
                "inspect failed",
                raw=f"error: sandbox '{name}' not found\n",
            )
        return info.model_copy(deep=True)

    def remove_sandbox(self, name: str, *, on_output: object = None) -> None:
        del on_output
        self.infos.pop(name, None)


def make_engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "ops"),
        OperationHistory(tmp_path / "ops"),
        SecretScrubber(),
        cancel_grace=2.0,
    )


def make_client(tmp_path: Path, stub: StubClient | None) -> TestClient:
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    state = AppState(
        version="0.1.0.dev0",
        config=AppConfig.create(data_dir=data_dir),
        settings=SettingsStore(data_dir / "settings.json"),
        auth=AuthService(BOOTSTRAP, scrubber=SecretScrubber()),
        scrubber=SecretScrubber(),
        policy=SecurityPolicy(port=PORT),
        port=PORT,
        started_at=utcnow(),
        webui_dir=data_dir / "webui",
    )
    service = SandboxService(
        cast(SbxApi, stub) if stub is not None else None,
        make_engine(tmp_path),
        state.settings,
    )
    versioned = APIRouter()
    versioned.include_router(
        build_sandboxes_router(cast(SbxApi, stub) if stub is not None else None, service),
        prefix=PREFIX,
    )
    app = create_app(state, extra_routers=[versioned])
    http = TestClient(app, base_url=f"http://127.0.0.1:{PORT}")
    ticket = http.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()["ticket"]
    session = http.post(
        f"{PREFIX}/auth/session",
        json={"ticket": ticket},
        headers=STATE_HEADER_ONLY,
    )
    assert session.status_code == 204
    return http


def test_cleanup_preview_route_is_not_shadowed_by_name(tmp_path: Path) -> None:
    stub = StubClient()
    stub.add("stopped-one")
    stub.add("running-one", state="running")
    stub.add(SYSTEM_SANDBOX_NAME, agent=SYSTEM_SANDBOX_NAME)
    http = make_client(tmp_path, stub)

    response = http.get(f"{PREFIX}/sandboxes/cleanup")
    assert response.status_code == 200
    body = response.json()
    assert [item["name"] for item in body["items"]] == ["stopped-one", SYSTEM_SANDBOX_NAME]
    item = body["items"][0]
    assert set(item) == {"name", "agent", "status", "image", "system", "removable", "reason"}
    assert item["removable"] is True and item["reason"] is None
    system = body["items"][1]
    assert system["system"] is True and system["removable"] is False
    assert system["reason"] == {
        "code": "sandbox.system_protected",
        "params": {"name": SYSTEM_SANDBOX_NAME},
    }


def test_cleanup_submit_route_and_validation(tmp_path: Path) -> None:
    stub = StubClient()
    stub.add("stopped-one")
    stub.add("running-one", state="running")
    http = make_client(tmp_path, stub)

    response = http.post(
        f"{PREFIX}/sandboxes/cleanup",
        json={"names": ["stopped-one", "running-one"]},
        headers=STATE_HEADER_ONLY,
    )
    assert response.status_code == 202
    body = response.json()
    assert body["type"] == "sandbox.cleanup"
    assert body["title"]["code"] == "op.sandbox.cleanup"
    assert body["title"]["params"] == {"count": 2}

    empty = http.post(
        f"{PREFIX}/sandboxes/cleanup",
        json={"names": []},
        headers=STATE_HEADER_ONLY,
    )
    assert empty.status_code == 400
    assert empty.json()["error"]["code"] == "request.invalid"

    too_many = http.post(
        f"{PREFIX}/sandboxes/cleanup",
        json={"names": [f"s-{index}" for index in range(501)]},
        headers=STATE_HEADER_ONLY,
    )
    assert too_many.status_code == 400
    assert too_many.json()["error"]["code"] == "request.invalid"


def test_cleanup_routes_without_sbx_are_503(tmp_path: Path) -> None:
    http = make_client(tmp_path, None)
    preview = http.get(f"{PREFIX}/sandboxes/cleanup")
    assert preview.status_code == 503
    assert preview.json()["error"]["code"] == "system.no_sbx"
    submit = http.post(
        f"{PREFIX}/sandboxes/cleanup",
        json={"names": ["web"]},
        headers=STATE_HEADER_ONLY,
    )
    assert submit.status_code == 503
    assert submit.json()["error"]["code"] == "system.no_sbx"
