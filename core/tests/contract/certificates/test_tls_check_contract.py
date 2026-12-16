"""Контракт маршрута POST /sandboxes/{name}/tls-check (T-2.7.18)."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, cast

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
from sbx_studio.app.certificates_part import build_certificates_part
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxInfo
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
    """Клиент-заглушка для маршрута: карточка песочницы и отмена."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}

    def add(self, name: str, *, state: str = "running") -> SandboxInfo:
        info = SandboxInfo(name=name, agent="shell", state=state, image="")
        self.infos[name] = info
        return info

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        info = self.infos.get(name)
        if info is None:
            raise SbxError(
                "sbx.command_failed",
                {"args": ["inspect", name, "--format", "json"], "exitCode": 1},
                f"inspect {name} failed",
                raw=f"error: sandbox '{name}' not found\n",
                exit_code=1,
            )
        return info.model_copy(deep=True)

    def cancel_active(self) -> int:
        return 0

    def __getattr__(self, item: str) -> Any:
        raise AttributeError(item)


class Harness:
    def __init__(
        self,
        tmp_path: Path,
        *,
        with_client: bool = True,
        with_provider: bool = True,
    ) -> None:
        self.stub = StubClient() if with_client else None
        data_dir = tmp_path / "data"
        self.settings = SettingsStore(data_dir / "settings.json")
        self.library = LibraryService(self.settings)
        self.library.create_library(tmp_path / "lib", "Test library")
        if with_provider:
            providers = self.library.current().root / "providers"
            providers.mkdir(parents=True, exist_ok=True)
            (providers / "corp.yaml").write_text(
                "schema: 1\n"
                "title: Corp\n"
                "endpoint: http://localhost:11434/v1\n"
                "local: true\n"
                "certificates:\n"
                "  - corp-root-ca\n",
                encoding="utf-8",
            )
        scrubber = SecretScrubber()
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(data_dir),
            OperationHistory(data_dir),
            scrubber,
            cancel_grace=0.5,
        )
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=data_dir, port=PORT),
            settings=self.settings,
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=data_dir / "webui",
        )
        client = cast(SbxApi, self.stub) if self.stub is not None else None
        self.part = build_certificates_part(engine=self.engine, client=client, library=self.library)
        versioned = APIRouter()
        versioned.include_router(self.part.router, prefix=PREFIX)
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


def wait_operation(h: Harness, operation_id: str, timeout: float = 5.0) -> Any:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        operation = h.engine.get(operation_id)
        if operation is not None and operation.status.value in {
            "succeeded",
            "failed",
            "interrupted",
        }:
            return operation
        time.sleep(0.02)
    raise AssertionError("operation never reached a terminal state")


def test_tls_check_route_returns_202_and_runs_diagnostic(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")

        response = h.http.post(
            f"{PREFIX}/sandboxes/demo/tls-check",
            json={"provider": "corp"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202
        operation = response.json()
        assert operation["type"] == "cert.tls_check"
        assert operation["object"] == "demo"
        assert operation["title"] == {
            "code": "op.cert.tls_check",
            "params": {"provider": "corp", "sandbox": "demo"},
        }
        done = wait_operation(h, operation["id"])
        assert done.status.value == "succeeded"
        assert done.error is None
        steps = {step.id: step for step in done.steps}
        assert steps["check"].detail == {
            "provider": "corp",
            "endpoint": "http://localhost:11434/v1",
            "host": "localhost",
            "port": 11434,
            "scheme": "http",
        }
        for step_id in ("resolve", "host", "rule", "sandbox", "chain", "agent"):
            assert steps[step_id].status.value == "skipped"
            assert steps[step_id].detail == {"reason": "not_https"}
        assert steps["verdict"].status.value == "failed"
        assert steps["verdict"].detail["verdict"] == "not_https"


def test_tls_check_route_validates_body_and_provider(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")

        empty = h.http.post(
            f"{PREFIX}/sandboxes/demo/tls-check",
            json={"provider": ""},
            headers=STATE_HEADER_ONLY,
        )
        assert empty.status_code == 422
        missing = h.http.post(
            f"{PREFIX}/sandboxes/demo/tls-check",
            json={},
            headers=STATE_HEADER_ONLY,
        )
        assert missing.status_code == 422

        unknown = h.http.post(
            f"{PREFIX}/sandboxes/demo/tls-check",
            json={"provider": "ghost"},
            headers=STATE_HEADER_ONLY,
        )
        assert unknown.status_code == 404
        assert unknown.json()["error"]["code"] == "tls.provider_not_found"
        assert unknown.json()["error"]["params"]["value"] == "ghost"
        assert h.engine.list() == []


def test_tls_check_route_without_sbx_returns_503(tmp_path: Path) -> None:
    with Harness(tmp_path, with_client=False) as h:
        response = h.http.post(
            f"{PREFIX}/sandboxes/demo/tls-check",
            json={"provider": "corp"},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"
