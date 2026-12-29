"""Контракт маршрутов действий с песочницами и портов через приложение (пакет 2.5)."""

from __future__ import annotations

import time
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, cast

import pytest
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
from sbx_studio.app.sandboxes_part import build_sandboxes_part
from sbx_studio.app.state import AppState
from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sandboxes import ports as sandbox_ports
from sbx_studio.sandboxes.environment import DEFAULT_NO_PROXY
from sbx_studio.sandboxes.ports import PortCheck
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import (
    PortMapping,
    SandboxInfo,
    SandboxSummary,
    TemplateImage,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


def _not_found(name: str) -> SbxError:
    return SbxError(
        "sbx.command_failed",
        {"args": ["inspect", name, "--format", "json"], "exitCode": 1},
        f"inspect {name} failed",
        raw=f"error: sandbox '{name}' not found\n",
        exit_code=1,
    )


class StubClient:
    """Подменённый клиент песочниц для маршрутов: состояние в памяти."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.templates: list[TemplateImage] = []
        self.ports: list[PortMapping] = []
        self.create_calls: list[dict[str, Any]] = []
        self.publish_specs: list[str] = []
        self.unpublish_specs: list[str] = []
        self.publish_error: Exception | None = None
        self.calls: list[str] = []

    def add(self, name: str, *, state: str = "stopped") -> SandboxInfo:
        info = SandboxInfo(name=name, agent="shell", state=state)
        self.infos[name] = info
        return info

    def list_sandboxes(self, *, on_output: object = None) -> list[SandboxSummary]:
        del on_output
        self.calls.append("ls")
        return [
            SandboxSummary(name=info.name, agent=info.agent, status=info.state)
            for info in self.infos.values()
        ]

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        self.calls.append(f"inspect:{name}")
        info = self.infos.get(name)
        if info is None:
            raise _not_found(name)
        return info.model_copy(deep=True)

    def list_all_templates(self, *, on_output: object = None) -> list[TemplateImage]:
        del on_output
        return list(self.templates)

    def create_sandbox(
        self,
        name: str,
        *,
        template: str | None,
        template_pull: str = "never",
        agent: str = "shell",
        workspaces: Sequence[str] = (),
        env: Mapping[str, str] | None = None,
        cpus: int | None = None,
        memory: str | None = None,
        publish: Sequence[str] = (),
        skills: str | None = None,
        on_output: Any = None,
    ) -> SandboxInfo:
        self.create_calls.append(
            {
                "name": name,
                "template": template,
                "template_pull": template_pull,
                "agent": agent,
                "workspaces": list(workspaces),
                "env": dict(env or {}),
                "cpus": cpus,
                "memory": memory,
                "publish": list(publish),
                "skills": skills,
            }
        )
        if on_output is not None:
            on_output("stdout", f"Created sandbox {name}")
            for value in (env or {}).values():
                on_output("stdout", f"env value: {value}")
        info = self.add(name, state="running")
        if workspaces:
            info.workspace = workspaces[0]
        return info.model_copy(deep=True)

    def start_sandbox(self, name: str, *, on_output: object = None) -> None:
        del on_output
        self.calls.append(f"start:{name}")
        info = self.infos.get(name)
        if info is None:
            raise _not_found(name)
        info.state = "running"

    def stop_sandbox(self, name: str, *, on_output: object = None) -> None:
        del on_output
        self.calls.append(f"stop:{name}")
        info = self.infos.get(name)
        if info is None:
            raise _not_found(name)
        info.state = "stopped"

    def remove_sandbox(self, name: str, *, on_output: object = None) -> None:
        del on_output
        self.calls.append(f"remove:{name}")
        self.infos.pop(name, None)

    def list_ports(self, name: str, *, on_output: object = None) -> list[PortMapping]:
        del on_output
        self.calls.append(f"ports:{name}")
        return [item.model_copy(deep=True) for item in self.ports]

    def publish_port(
        self,
        name: str,
        spec: str,
        *,
        on_output: object = None,
    ) -> list[PortMapping]:
        del on_output
        self.publish_specs.append(spec)
        if self.publish_error is not None:
            raise self.publish_error
        return [item.model_copy(deep=True) for item in self.ports]

    def unpublish_port(
        self,
        name: str,
        spec: str,
        *,
        on_output: object = None,
    ) -> list[PortMapping]:
        del name, on_output
        self.unpublish_specs.append(spec)
        return [item.model_copy(deep=True) for item in self.ports]

    def cancel_active(self) -> int:
        return 0


class Harness:
    """Каркас API и часть песочниц на заглушке клиента."""

    def __init__(self, tmp_path: Path, *, with_client: bool = True) -> None:
        self.stub = StubClient() if with_client else None
        data_dir = tmp_path / "data"
        self.settings = SettingsStore(data_dir / "settings.json")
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
        self.part = build_sandboxes_part(client, engine=self.engine, settings=self.settings)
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


def wait_operation(h: Harness, op_id: str, timeout: float = 5.0) -> Any:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        operation = h.engine.get(op_id)
        if operation is not None and operation.status.value in {
            "succeeded",
            "failed",
            "interrupted",
        }:
            return operation
        time.sleep(0.02)
    raise AssertionError("operation never reached a terminal state")


def test_create_returns_202_and_env_secret_not_in_log(tmp_path: Path) -> None:
    workspace = tmp_path / "work"
    workspace.mkdir()
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.templates = [TemplateImage(repository="docker.io/library/demo", tag="1.0.0")]
        marker = "CONTRACT-SECRET-MARKER-98765"
        response = h.http.post(
            f"{PREFIX}/sandboxes",
            json={
                "name": "demo",
                "template": "docker.io/library/demo:1.0.0",
                "workspaces": [str(workspace)],
                "env": {"API_KEY": marker},
                "cpus": 2,
                "memory": "1g",
                "publish": ["127.0.0.1:14096:4096/tcp"],
            },
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "sandbox.create"
        assert body["object"] == "demo"
        assert body["title"] == {"code": "op.sandbox.create", "params": {"name": "demo"}}
        assert body["queueClass"] == "sandbox:demo"

        done = wait_operation(h, body["id"])
        assert done.status.value == "succeeded"
        assert h.stub.create_calls == [
            {
                "name": "demo",
                "template": "docker.io/library/demo:1.0.0",
                "template_pull": "never",
                "agent": "shell",
                "workspaces": [str(workspace)],
                "env": {
                    "API_KEY": marker,
                    "NO_PROXY": DEFAULT_NO_PROXY,
                    "no_proxy": DEFAULT_NO_PROXY,
                },
                "cpus": 2,
                "memory": "1g",
                "publish": ["127.0.0.1:14096:4096/tcp"],
                "skills": None,
            }
        ]
        log = h.engine.logs.read_text(body["id"])
        assert "Created sandbox demo" in log
        assert marker not in log


def test_invalid_name_body_fails_operation_with_202(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/sandboxes",
            json={"name": "bad name"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202
        done = wait_operation(h, response.json()["id"])

        assert done.status.value == "failed"
        assert done.error is not None
        assert done.error.code == "sandbox.name_invalid"
        assert done.error.params == {"name": "bad name", "reason": "characters"}


def test_action_routes_return_202(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="stopped")

        started = h.http.post(f"{PREFIX}/sandboxes/demo/start", headers=STATE_HEADER_ONLY)
        assert started.status_code == 202
        start_op = started.json()
        assert start_op["type"] == "sandbox.start"
        assert start_op["object"] == "demo"
        assert start_op["queueClass"] == "sandbox:demo"
        assert start_op["title"] == {"code": "op.sandbox.start", "params": {"name": "demo"}}
        assert wait_operation(h, start_op["id"]).status.value == "succeeded"

        h.stub.add("web", state="running")
        stopped = h.http.post(f"{PREFIX}/sandboxes/web/stop", headers=STATE_HEADER_ONLY)
        assert stopped.status_code == 202
        stop_op = stopped.json()
        assert stop_op["type"] == "sandbox.stop"
        assert stop_op["title"] == {"code": "op.sandbox.stop", "params": {"name": "web"}}
        assert wait_operation(h, stop_op["id"]).status.value == "succeeded"

        h.stub.add("web2", state="running")
        stopped_restart = h.http.post(
            f"{PREFIX}/sandboxes/web2/stop",
            json={"restart": True},
            headers=STATE_HEADER_ONLY,
        )
        assert stopped_restart.status_code == 202
        assert stopped_restart.json()["title"]["code"] == "op.sandbox.restart"
        assert wait_operation(h, stopped_restart.json()["id"]).status.value == "succeeded"

        restarted = h.http.post(f"{PREFIX}/sandboxes/demo/restart", headers=STATE_HEADER_ONLY)
        assert restarted.status_code == 202
        restart_op = restarted.json()
        assert restart_op["type"] == "sandbox.stop"
        assert restart_op["title"] == {"code": "op.sandbox.restart", "params": {"name": "demo"}}
        assert wait_operation(h, restart_op["id"]).status.value == "succeeded"

        removed = h.http.post(
            f"{PREFIX}/sandboxes/demo/remove",
            json={"confirmName": "demo"},
            headers=STATE_HEADER_ONLY,
        )
        assert removed.status_code == 202
        remove_op = removed.json()
        assert remove_op["type"] == "sandbox.remove"
        assert remove_op["title"] == {
            "code": "op.sandbox.remove",
            "params": {"name": "demo"},
        }
        assert wait_operation(h, remove_op["id"]).status.value == "succeeded"


def test_unknown_sandbox_action_fails_operation_not_route(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(f"{PREFIX}/sandboxes/ghost/start", headers=STATE_HEADER_ONLY)

        assert response.status_code == 202
        done = wait_operation(h, response.json()["id"])

        assert done.status.value == "failed"
        assert done.error is not None
        assert done.error.code == "sandbox.not_found"
        assert done.error.params == {"name": "ghost"}


def test_remove_system_sandbox_protected(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("sbx-kit-builder", state="stopped")
        response = h.http.post(
            f"{PREFIX}/sandboxes/sbx-kit-builder/remove",
            json={"confirmName": "sbx-kit-builder"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202
        done = wait_operation(h, response.json()["id"])

        assert done.status.value == "failed"
        assert done.error is not None
        assert done.error.code == "sandbox.system_protected"
        assert "remove:sbx-kit-builder" not in h.stub.calls


def test_routes_are_503_without_client(tmp_path: Path) -> None:
    with Harness(tmp_path, with_client=False) as h:
        posts = [
            (f"{PREFIX}/sandboxes", {"name": "demo"}),
            (f"{PREFIX}/sandboxes/demo/start", None),
            (f"{PREFIX}/sandboxes/demo/stop", None),
            (f"{PREFIX}/sandboxes/demo/restart", None),
            (f"{PREFIX}/sandboxes/demo/remove", {}),
            (f"{PREFIX}/sandboxes/demo/ports", {"sandboxPort": 4096}),
        ]
        for path, body in posts:
            response = h.http.post(
                path,
                json=body if body is not None else None,
                headers=STATE_HEADER_ONLY,
            )
            assert response.status_code == 503, path
            assert response.json()["error"]["code"] == "system.no_sbx"

        deleted = h.http.delete(f"{PREFIX}/sandboxes/demo/ports/14096", headers=STATE_HEADER_ONLY)
        assert deleted.status_code == 503
        assert deleted.json()["error"]["code"] == "system.no_sbx"

        checked = h.http.get(f"{PREFIX}/sandboxes/demo/ports/14096/check")
        assert checked.status_code == 503
        assert checked.json()["error"]["code"] == "system.no_sbx"


def test_publish_unpublish_and_check_ports(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")
        h.stub.ports = [
            PortMapping(
                host_ip="127.0.0.1",
                host_port=14096,
                sandbox_port=4096,
                protocol="tcp4",
                inactive=False,
            )
        ]

        published = h.http.post(
            f"{PREFIX}/sandboxes/demo/ports",
            json={"sandboxPort": 4096, "hostPort": 14096, "protocol": "tcp"},
            headers=STATE_HEADER_ONLY,
        )
        assert published.status_code == 200
        assert published.json() == [
            {
                "hostIp": "127.0.0.1",
                "hostPort": 14096,
                "sandboxPort": 4096,
                "protocol": "tcp4",
                "inactive": False,
            }
        ]
        assert h.stub.publish_specs == ["127.0.0.1:14096:4096/tcp"]

        deleted = h.http.delete(f"{PREFIX}/sandboxes/demo/ports/14096", headers=STATE_HEADER_ONLY)
        assert deleted.status_code == 200
        assert deleted.json()[0]["hostPort"] == 14096
        assert h.stub.unpublish_specs == ["127.0.0.1:14096:4096"]

        async def fake_check(host_port: int, **_: Any) -> PortCheck:
            return PortCheck(reachable=True, status_code=200, error=None)

        monkeypatch.setattr(sandbox_ports, "check_port", fake_check)
        checked = h.http.get(f"{PREFIX}/sandboxes/demo/ports/14096/check")
        assert checked.status_code == 200
        assert checked.json() == {"reachable": True, "statusCode": 200, "error": None}


def test_publish_port_cli_error_is_error_body(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")
        h.stub.publish_error = SbxError(
            "sbx.command_failed",
            {"args": ["port", "publish"], "exitCode": 1},
            "port publish failed",
            raw="error: sandbox demo is not running",
            exit_code=1,
        )

        response = h.http.post(
            f"{PREFIX}/sandboxes/demo/ports",
            json={"sandboxPort": 4096, "hostPort": 14096},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 409
        error = response.json()["error"]
        assert error["code"] == "sbx.command_failed"
        assert "not running" in error["output"]


def test_publish_port_busy_is_coded_error(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")
        h.stub.add("other", state="running")
        h.stub.ports = [
            PortMapping(
                host_ip="127.0.0.1",
                host_port=14096,
                sandbox_port=4096,
                protocol="tcp4",
                inactive=False,
            )
        ]
        h.stub.publish_error = SbxError(
            "sbx.command_failed",
            {"args": ["port", "publish"], "exitCode": 1},
            "port publish failed",
            raw="Bind for 127.0.0.1:14096 failed: port is already allocated",
            exit_code=1,
        )

        response = h.http.post(
            f"{PREFIX}/sandboxes/demo/ports",
            json={"sandboxPort": 4096, "hostPort": 14096},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 409
        error = response.json()["error"]
        assert error["code"] == "sandbox.port_busy"
        assert error["params"] == {"port": 14096, "sandbox": "other"}
        assert error["hints"] == ["sandbox.hint.port_busy"]


def test_create_passes_skills_mode(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/sandboxes",
            json={"name": "demo", "skills": "readwrite"},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 202
        done = wait_operation(h, response.json()["id"])
        assert done.status.value == "succeeded"
        assert h.stub is not None
        assert h.stub.create_calls[-1]["skills"] == "readwrite"

        invalid = h.http.post(
            f"{PREFIX}/sandboxes",
            json={"name": "other", "skills": "all"},
            headers=STATE_HEADER_ONLY,
        )
        assert invalid.status_code == 400
        assert invalid.json()["error"]["code"] == "request.invalid"
