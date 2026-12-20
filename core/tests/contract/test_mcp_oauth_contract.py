"""Контракт маршрутов авторизации OAuth MCP-серверов (FR-MCP-03, T-3.7.7)."""

from __future__ import annotations

import threading
import time
from collections.abc import Sequence
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.mcp import build_mcp_router
from sbx_studio.events.bus import EventBus
from sbx_studio.mcp.oauth import DemoMcpOauthSource, McpOauthOutcome, McpOauthSource
from sbx_studio.mcp.service import McpControl, McpOAuthService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.scrubber import SecretScrubber

PREFIX = "/api/v1"
SERVER = "demo-remote"
OAUTH_URL = "https://auth.example.test/oauth/authorize?code=abc123"


class StubClient:
    """Клиент в памяти: список серверов, статусы и удаление авторизации."""

    def __init__(self, names: Sequence[str] = (SERVER,)) -> None:
        self.names = list(names)
        self.statuses: dict[str, dict[str, Any] | None] = {SERVER: {"status": "unauthorized"}}
        self.list_calls = 0
        self.status_calls: list[str] = []
        self.remove_calls: list[str] = []
        self.status_failure: SbxError | None = None
        self.remove_failure: SbxError | None = None

    def mcp_list(self) -> list[Any]:
        self.list_calls += 1
        return [SimpleNamespace(name=name) for name in self.names]

    def mcp_auth_status(self, name: str, *, on_output: Any = None) -> dict[str, Any] | None:
        del on_output
        self.status_calls.append(name)
        if self.status_failure is not None:
            raise self.status_failure
        return self.statuses.get(name)

    def mcp_auth_remove(self, name: str, *, on_output: Any = None) -> str:
        del on_output
        self.remove_calls.append(name)
        if self.remove_failure is not None:
            raise self.remove_failure
        self.statuses[name] = {"status": "unauthorized"}
        return f"Removed OAuth credentials for {name}"

    def cancel_active(self) -> int:
        return 0


class FakeSource:
    """Источник сеанса: ссылка, немедленный или блокирующий до отмены исход."""

    def __init__(self, *, block: bool = False) -> None:
        self.block = block
        self.opened = threading.Event()
        self.release = threading.Event()
        self.saw_cancel = threading.Event()
        self.calls: list[tuple[str, list[str], bool]] = []

    def run(
        self,
        name: str,
        scopes: Sequence[str],
        no_scope: bool,
        *,
        timeout: float = 300.0,
        on_output: Any = None,
        on_url: Any = None,
        cancel: threading.Event | None = None,
    ) -> McpOauthOutcome:
        del timeout, on_output
        self.calls.append((name, list(scopes), no_scope))
        self.opened.set()
        if on_url is not None:
            on_url(OAUTH_URL)
        if self.block:
            while not self.release.is_set():
                if cancel is not None and cancel.is_set():
                    self.saw_cancel.set()
                    return McpOauthOutcome(exit_code=None, reason="cancelled")
                time.sleep(0.01)
        return McpOauthOutcome(exit_code=0, reason=None)


class _NoServers:
    """Заглушка службы списка: маршруты авторизации её методы не вызывают."""

    def list(self) -> list[Any]:
        return []


class Harness:
    def __init__(
        self,
        tmp_path: Path,
        *,
        stub: StubClient | None = None,
        source: McpOauthSource | None = None,
        with_client: bool = True,
    ) -> None:
        data_dir = tmp_path / "data"
        data_dir.mkdir(parents=True)
        self.stub = stub if stub is not None else StubClient()
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(data_dir),
            OperationHistory(data_dir),
            SecretScrubber(),
            cancel_grace=2.0,
        )
        client = cast(SbxApi, self.stub) if with_client else None
        oauth = McpOAuthService(client=client, engine=self.engine, oauth_source=source)
        app = FastAPI()
        install_error_handlers(app)
        app.include_router(
            build_mcp_router(cast(McpControl, _NoServers()), oauth),
            prefix=PREFIX,
        )
        self._client = TestClient(app)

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


def test_read_auth_status_200_404_503(tmp_path: Path) -> None:
    stub = StubClient()
    stub.statuses[SERVER] = {
        "status": "authorized",
        "scopes_granted": ["read"],
        "scopes_requested": ["read"],
        "scopes_supported": ["read", "write"],
        "next_step": "sbx mcp auth demo-remote",
    }
    with Harness(tmp_path, stub=stub) as h:
        response = h.http.get(f"{PREFIX}/mcp/servers/{SERVER}/auth")
        assert response.status_code == 200
        assert response.json() == {
            "status": "authorized",
            "scopesGranted": ["read"],
            "scopesRequested": ["read"],
            "scopesSupported": ["read", "write"],
            "nextStep": "sbx mcp auth demo-remote",
        }

        missing = h.http.get(f"{PREFIX}/mcp/servers/other/auth")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "mcp.not_found"
        assert missing.json()["error"]["params"] == {"name": "other"}

        stub.status_failure = SbxError(
            "sbx.command_failed",
            {"args": ["mcp", "auth", "status", SERVER, "--format", "json"], "exitCode": 2},
            "mcp auth status failed",
            exit_code=2,
        )
        failed = h.http.get(f"{PREFIX}/mcp/servers/{SERVER}/auth")
        assert failed.status_code == 503
        assert failed.json()["error"]["code"] == "mcp.auth_status_unavailable"
        assert failed.json()["error"]["params"] == {"exitCode": 2}


def test_auth_routes_are_503_without_client(tmp_path: Path) -> None:
    with Harness(tmp_path, with_client=False) as h:
        read = h.http.get(f"{PREFIX}/mcp/servers/{SERVER}/auth")
        assert read.status_code == 503
        assert read.json()["error"]["code"] == "system.no_sbx"

        start = h.http.post(
            f"{PREFIX}/mcp/servers/{SERVER}/auth",
            json={"scopes": [], "noScope": False},
        )
        assert start.status_code == 503
        assert start.json()["error"]["code"] == "system.no_sbx"

        removed = h.http.delete(f"{PREFIX}/mcp/servers/{SERVER}/auth")
        assert removed.status_code == 503
        assert removed.json()["error"]["code"] == "system.no_sbx"


def test_start_auth_returns_202_and_operation_succeeds(tmp_path: Path) -> None:
    stub = StubClient()
    stub.statuses[SERVER] = {"status": "authorized"}
    source = FakeSource()
    with Harness(tmp_path, stub=stub, source=source) as h:
        response = h.http.post(
            f"{PREFIX}/mcp/servers/{SERVER}/auth",
            json={"scopes": ["read"], "noScope": False},
        )
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "mcp.auth"
        assert body["title"] == {"code": "op.mcp.auth", "params": {"name": SERVER}}
        assert body["object"] == SERVER
        done = h.wait(body["id"])
        assert done.status is OperationStatus.SUCCEEDED
        assert [step.id for step in done.steps] == ["start", "wait", "verify"]
        assert done.steps[0].detail == {"url": OAUTH_URL}
        assert source.calls == [(SERVER, ["read"], False)]


def test_start_auth_returns_404_for_unknown_server(tmp_path: Path) -> None:
    stub = StubClient(names=["other"])
    with Harness(tmp_path, stub=stub, source=FakeSource()) as h:
        response = h.http.post(
            f"{PREFIX}/mcp/servers/{SERVER}/auth",
            json={"scopes": [], "noScope": False},
        )
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "mcp.not_found"
        assert response.json()["error"]["params"] == {"name": SERVER}


def test_start_auth_conflict_409_while_running(tmp_path: Path) -> None:
    stub = StubClient()
    stub.statuses[SERVER] = {"status": "authorized"}
    source = FakeSource(block=True)
    with Harness(tmp_path, stub=stub, source=source) as h:
        first = h.http.post(
            f"{PREFIX}/mcp/servers/{SERVER}/auth",
            json={"scopes": [], "noScope": False},
        )
        assert first.status_code == 202
        assert source.opened.wait(2.0)
        second = h.http.post(
            f"{PREFIX}/mcp/servers/{SERVER}/auth",
            json={"scopes": [], "noScope": False},
        )
        assert second.status_code == 409
        assert second.json()["error"]["code"] == "mcp.auth_running"
        assert second.json()["error"]["params"] == {"name": SERVER}

        # Отпускаем первый сеанс: после завершения имя снова свободно.
        source.release.set()
        done = h.wait(first.json()["id"])
        assert done.status is OperationStatus.SUCCEEDED
        third = h.http.post(
            f"{PREFIX}/mcp/servers/{SERVER}/auth",
            json={"scopes": [], "noScope": False},
        )
        assert third.status_code == 202
        assert h.wait(third.json()["id"]).status is OperationStatus.SUCCEEDED


def test_start_auth_demo_refusal_fails_operation(tmp_path: Path) -> None:
    # Демо-отказ — внутри операции (как у secret.oauth и остальных mcp.*):
    # 202, операция завершается ошибкой на шаге start.
    with Harness(tmp_path, source=DemoMcpOauthSource()) as h:
        response = h.http.post(
            f"{PREFIX}/mcp/servers/{SERVER}/auth",
            json={"scopes": ["read"], "noScope": False},
        )
        assert response.status_code == 202
        done = h.wait(response.json()["id"])
        assert done.status is OperationStatus.FAILED
        assert done.error is not None
        assert done.error.code == "sbx.demo_no_record"
        assert done.error.params == {"args": ["mcp", "auth", SERVER, "--scope", "read"]}
        assert done.steps[0].id == "start"
        assert done.steps[0].status is StepStatus.FAILED


def test_remove_auth_returns_202_and_operation_succeeds(tmp_path: Path) -> None:
    stub = StubClient()
    stub.statuses[SERVER] = {"status": "authorized"}
    with Harness(tmp_path, stub=stub) as h:
        response = h.http.delete(f"{PREFIX}/mcp/servers/{SERVER}/auth")
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "mcp.auth_remove"
        assert body["title"] == {"code": "op.mcp.auth_remove", "params": {"name": SERVER}}
        assert body["object"] == SERVER
        done = h.wait(body["id"])
        assert done.status is OperationStatus.SUCCEEDED
        assert [step.id for step in done.steps] == ["check", "command", "verify"]
        assert stub.remove_calls == [SERVER]


def test_remove_auth_command_failure_fails_operation(tmp_path: Path) -> None:
    stub = StubClient()
    stub.statuses[SERVER] = {"status": "authorized"}
    stub.remove_failure = SbxError(
        "sbx.command_failed",
        {"args": ["mcp", "auth", "rm", SERVER, "--force"], "exitCode": 1},
        "mcp auth rm failed",
        exit_code=1,
    )
    with Harness(tmp_path, stub=stub) as h:
        response = h.http.delete(f"{PREFIX}/mcp/servers/{SERVER}/auth")
        assert response.status_code == 202
        done = h.wait(response.json()["id"])
        assert done.status is OperationStatus.FAILED
        assert done.error is not None
        assert done.error.code == "mcp.auth_remove_failed"
        assert done.error.params == {"exitCode": 1}
