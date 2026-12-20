"""Контракт маршрутов MCP-серверов: список, карточка, операции, ошибки (T-3.7.6)."""

from __future__ import annotations

import time
from collections.abc import Sequence
from pathlib import Path
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.mcp import build_mcp_router
from sbx_studio.events.bus import EventBus
from sbx_studio.mcp.service import McpOAuthService, McpService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import SandboxInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.scrubber import SecretScrubber

PREFIX = "/api/v1"
FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "sbx"


class StubMcp:
    """Клиент MCP в памяти для контрактных тестов."""

    def __init__(self) -> None:
        self.servers: list[dict[str, Any]] = [
            {
                "name": "remote",
                "transport": "url",
                "url": "https://mcp.example.test/mcp",
                "command": None,
                "args": [],
                "working_dir": None,
                "requires_oauth": True,
                "auth_status": "unauthorized",
                "usable": False,
                "next_step": "sbx mcp auth remote",
                "headers": [{"name": "Authorization", "value": "Bearer ${token}"}],
                "sandbox_identity_headers": False,
                "sandbox": None,
                "source": "local",
                "description": "Remote server",
                "local": False,
                "oauth_authorization_server": "https://auth.example.test/metadata",
                "client_id": "client-1",
                "scopes": ["read", "write"],
                "resource": "https://api.example.test/mcp",
            }
        ]
        self.infos: dict[str, SandboxInfo] = {
            "running-sbx": SandboxInfo(name="running-sbx", state="running", mcp_servers=[]),
            "stopped-sbx": SandboxInfo(name="stopped-sbx", state="stopped", mcp_servers=[]),
        }
        self.add_calls: list[list[str]] = []
        self.remove_calls: list[str] = []
        self.load_calls: list[tuple[str, str]] = []
        self.unload_calls: list[tuple[str, str]] = []
        self.inspect_calls: list[tuple[str, str | None]] = []

    def mcp_list(self, *, on_output: Any = None) -> list[dict[str, Any]]:
        del on_output
        return [dict(server) for server in self.servers]

    def mcp_inspect(
        self, name: str, *, sandbox: str | None = None, on_output: Any = None
    ) -> dict[str, Any] | None:
        del on_output
        self.inspect_calls.append((name, sandbox))
        for server in self.servers:
            if server["name"] == name:
                return dict(server)
        return None

    def mcp_add(self, args: Sequence[str], *, on_output: Any = None) -> str:
        del on_output
        items = list(args)
        self.add_calls.append(items)
        name = items[2]
        self.servers.append(
            {
                "name": name,
                "transport": "url" if "--url" in items else "command",
                "url": items[items.index("--url") + 1] if "--url" in items else None,
                "command": items[items.index("--command") + 1] if "--command" in items else None,
                "args": [],
                "working_dir": None,
                "requires_oauth": False,
                "auth_status": "not_required",
                "usable": None,
                "next_step": None,
                "headers": [],
                "sandbox_identity_headers": False,
                "sandbox": None,
                "source": None,
            }
        )
        return "Registered MCP server\n"

    def mcp_remove(self, name: str, *, on_output: Any = None) -> str:
        del on_output
        self.remove_calls.append(name)
        self.servers = [server for server in self.servers if server["name"] != name]
        return "Removed MCP server\n"

    def mcp_load(self, name: str, sandbox: str, *, on_output: Any = None) -> str:
        del on_output
        self.load_calls.append((name, sandbox))
        info = self.infos[sandbox]
        info.mcp_servers = [*info.mcp_servers, name]
        return "Loaded MCP server\n"

    def mcp_unload(self, name: str, sandbox: str, *, on_output: Any = None) -> str:
        del on_output
        self.unload_calls.append((name, sandbox))
        info = self.infos[sandbox]
        info.mcp_servers = [item for item in info.mcp_servers if item != name]
        return "Unloaded MCP server\n"

    def mcp_auth_status(self, name: str, *, on_output: Any = None) -> dict[str, Any] | None:
        del name, on_output
        return None

    def mcp_auth_remove(self, name: str, *, on_output: Any = None) -> str:
        del name, on_output
        return ""

    def inspect(self, name: str, *, on_output: Any = None) -> SandboxInfo:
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


class Harness:
    def __init__(self, tmp_path: Path, *, fake: bool = False, no_sbx: bool = False) -> None:
        data_dir = tmp_path / "data"
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(data_dir),
            OperationHistory(data_dir),
            SecretScrubber(),
            cancel_grace=0.5,
        )
        if no_sbx:
            self.client: Any = None
        elif fake:
            self.client = FakeSbx(RecordStore(FIXTURES))
        else:
            self.client = StubMcp()
        api = cast(SbxApi, self.client) if self.client is not None else None
        service = McpService(client=api, engine=self.engine)
        oauth = McpOAuthService(client=api, engine=self.engine)
        app = FastAPI()
        install_error_handlers(app)
        app.include_router(build_mcp_router(service, oauth), prefix=PREFIX)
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


def test_list_route_returns_views_and_demo_fake(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.get(f"{PREFIX}/mcp/servers")
        assert response.status_code == 200
        body = response.json()
        assert len(body) == 1
        assert body[0]["name"] == "remote"
        assert body[0]["transport"] == "url"
        assert body[0]["endpoint"] == "https://mcp.example.test/mcp"
        assert body[0]["requiresOauth"] is True
        assert body[0]["authStatus"] == "unauthorized"
        assert body[0]["nextStep"] == "sbx mcp auth remote"
        assert body[0]["headers"] == [
            {"name": "Authorization", "value": "Bearer ${token}", "secretSet": None}
        ]

    with Harness(tmp_path / "demo", fake=True) as h:
        response = h.http.get(f"{PREFIX}/mcp/servers")
        assert response.status_code == 200
        names = [item["name"] for item in response.json()]
        assert names == ["demo-remote", "demo-fetch", "demo-local"]


def test_detail_route_returns_card_and_404(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert isinstance(h.client, StubMcp)
        card = h.http.get(f"{PREFIX}/mcp/servers/remote", params={"sandbox": "dotnet10"})
        assert card.status_code == 200
        body = card.json()
        assert body["name"] == "remote"
        assert body["description"] == "Remote server"
        assert body["local"] is False
        assert body["oauthAuthorizationServer"] == "https://auth.example.test/metadata"
        assert body["clientId"] == "client-1"
        assert body["scopes"] == ["read", "write"]
        assert body["resource"] == "https://api.example.test/mcp"
        assert h.client.inspect_calls == [("remote", "dotnet10")]

        missing = h.http.get(f"{PREFIX}/mcp/servers/ghost")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "mcp.not_found"
        assert missing.json()["error"]["params"] == {"name": "ghost"}


def test_add_route_validates_body_and_submits_operation(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        for payload, code in (
            ({"name": "none", "url": "https://x.example/mcp"}, "mcp.name_invalid"),
            ({"name": "empty"}, "mcp.target_required"),
            (
                {"name": "both", "url": "https://x.example/mcp", "command": "node"},
                "mcp.target_ambiguous",
            ),
            (
                {"name": "dir", "url": "https://x.example/mcp", "workingDir": "/data"},
                "mcp.dir_without_command",
            ),
        ):
            invalid = h.http.post(f"{PREFIX}/mcp/servers", json=payload)
            assert invalid.status_code == 400, payload
            assert invalid.json()["error"]["code"] == code

        response = h.http.post(
            f"{PREFIX}/mcp/servers",
            json={
                "name": "new-server",
                "url": "https://new.example.test/mcp",
                "args": ["--one"],
                "headers": ["Accept: application/json"],
            },
        )
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "mcp.add"
        assert body["object"] == "new-server"
        assert body["queueClass"] == "mcp"
        assert body["title"] == {"code": "op.mcp.add", "params": {"name": "new-server"}}
        done = h.wait(body["id"])
        assert done.status is OperationStatus.SUCCEEDED
        assert [step.id for step in done.steps] == ["check", "command", "verify"]
        assert isinstance(h.client, StubMcp)
        assert h.client.add_calls == [
            [
                "mcp",
                "add",
                "new-server",
                "--url",
                "https://new.example.test/mcp",
                "--args",
                "--one",
                "--header",
                "Accept: application/json",
                "--skip-auth",
            ]
        ]
        assert "new-server" in [server["name"] for server in h.client.servers]


def test_remove_route_returns_202(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.delete(f"{PREFIX}/mcp/servers/remote")
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "mcp.remove"
        assert body["object"] == "remote"
        assert body["queueClass"] == "mcp"
        assert body["title"] == {"code": "op.mcp.remove", "params": {"name": "remote"}}
        done = h.wait(body["id"])
        assert done.status is OperationStatus.SUCCEEDED
        assert [step.id for step in done.steps] == ["check", "command", "verify"]
        assert isinstance(h.client, StubMcp)
        assert h.client.remove_calls == ["remote"]


def test_load_and_unload_routes_return_202(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        loaded = h.http.post(
            f"{PREFIX}/mcp/servers/remote/load",
            json={"sandbox": "running-sbx"},
        )
        assert loaded.status_code == 202
        load_body = loaded.json()
        assert load_body["type"] == "mcp.load"
        assert load_body["object"] == "running-sbx"
        assert load_body["queueClass"] == "sandbox:running-sbx"
        assert load_body["title"] == {
            "code": "op.mcp.load",
            "params": {"name": "remote", "sandbox": "running-sbx"},
        }
        load_done = h.wait(load_body["id"])
        assert load_done.status is OperationStatus.SUCCEEDED
        assert [step.id for step in load_done.steps] == ["check", "command", "verify"]
        assert isinstance(h.client, StubMcp)
        assert h.client.load_calls == [("remote", "running-sbx")]
        assert "remote" in h.client.infos["running-sbx"].mcp_servers

        unloaded = h.http.post(
            f"{PREFIX}/mcp/servers/remote/unload",
            json={"sandbox": "running-sbx"},
        )
        assert unloaded.status_code == 202
        unload_body = unloaded.json()
        assert unload_body["type"] == "mcp.unload"
        assert unload_body["object"] == "running-sbx"
        assert unload_body["queueClass"] == "sandbox:running-sbx"
        assert unload_body["title"] == {
            "code": "op.mcp.unload",
            "params": {"name": "remote", "sandbox": "running-sbx"},
        }
        unload_done = h.wait(unload_body["id"])
        assert unload_done.status is OperationStatus.SUCCEEDED
        assert [step.id for step in unload_done.steps] == ["check", "command", "verify"]
        assert h.client.unload_calls == [("remote", "running-sbx")]
        assert h.client.infos["running-sbx"].mcp_servers == []


def test_routes_are_503_without_client(tmp_path: Path) -> None:
    with Harness(tmp_path, no_sbx=True) as h:
        requests: list[tuple[str, str, dict[str, Any] | None]] = [
            ("GET", f"{PREFIX}/mcp/servers", None),
            ("GET", f"{PREFIX}/mcp/servers/remote", None),
            ("POST", f"{PREFIX}/mcp/servers", {"name": "new", "url": "https://x.example/mcp"}),
            ("DELETE", f"{PREFIX}/mcp/servers/remote", None),
            ("POST", f"{PREFIX}/mcp/servers/remote/load", {"sandbox": "running-sbx"}),
            ("POST", f"{PREFIX}/mcp/servers/remote/unload", {"sandbox": "running-sbx"}),
        ]
        for method, path, payload in requests:
            response = h.http.request(method, path, json=payload)
            assert response.status_code == 503, (method, path)
            assert response.json()["error"]["code"] == "system.no_sbx"
