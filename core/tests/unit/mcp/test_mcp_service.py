"""Служба MCP-серверов: проверка тела, список, карточка и операции ``mcp.*`` (T-3.7.6).

Операции проверяются на клиенте-заглушке с вариантными записями
``fixtures/sbx/mcp-*--exit0/exit1.json``: успех — три шага ``check`` →
``command`` → ``verify``, сбой — на каждом шаге; отказ демо-режима
``sbx.demo_no_record`` проверяется на ``FakeSbx``.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.mcp.service import (
    McpServerBody,
    McpService,
    validate_body,
)
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.mcp import (
    mcp_add_args,
    mcp_load_args,
    mcp_remove_args,
    mcp_unload_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import SandboxInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def _record(action: str, variant: str) -> dict[str, Any]:
    path = FIXTURES / f"mcp-{action}--{variant}.json"
    return cast(dict[str, Any], json.loads(path.read_text(encoding="utf-8")))


def _failure(action: str, args: list[str]) -> SbxError:
    record = _record(action, "exit1")
    return SbxError(
        "sbx.command_failed",
        {"args": list(args), "exitCode": record["exitCode"]},
        f"mcp {action} failed: {str(record['stderr']).strip()}",
        raw=str(record["stderr"]),
        exit_code=int(record["exitCode"]),
    )


REQUIRED_SERVER: dict[str, Any] = {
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
    "headers": [{"name": "Authorization", "value": "Bearer ${token}", "secret_set": True}],
    "sandbox_identity_headers": True,
    "sandbox": "dotnet10",
    "source": "local",
    "description": "Remote server",
    "local": False,
    "oauth_authorization_server": "https://auth.example.test/metadata",
    "client_id": "client-1",
    "scopes": ["read", "write"],
    "resource": "https://api.example.test/mcp",
}

COMMAND_SERVER: dict[str, Any] = {
    "name": "files",
    "transport": "command",
    "url": None,
    "command": "npx",
    "args": ["@modelcontextprotocol/server-filesystem"],
    "working_dir": "/data",
    "requires_oauth": False,
    "auth_status": "not_required",
    "usable": True,
    "next_step": None,
    "headers": [],
    "sandbox_identity_headers": False,
    "sandbox": None,
    "source": None,
}


class StubMcp:
    """Клиент MCP в памяти: серверы, песочницы и вариантные исходы команд."""

    def __init__(self) -> None:
        self.servers = [dict(REQUIRED_SERVER), dict(COMMAND_SERVER)]
        self.infos: dict[str, SandboxInfo] = {
            "running-sbx": SandboxInfo(name="running-sbx", state="running", mcp_servers=[]),
            "stopped-sbx": SandboxInfo(name="stopped-sbx", state="stopped", mcp_servers=[]),
        }
        self.list_error: SbxError | None = None
        self.inspect_server_error: SbxError | None = None
        self.sandbox_error: SbxError | None = None
        self.fail_add = False
        self.fail_remove = False
        self.fail_load = False
        self.fail_unload = False
        self.keep_add = False
        self.keep_remove = False
        self.keep_load = False
        self.keep_unload = False
        self.add_output = str(_record("add", "exit0")["stdout"])
        self.remove_output = str(_record("rm", "exit0")["stdout"])
        self.load_output = str(_record("load", "exit0")["stdout"])
        self.unload_output = str(_record("unload", "exit0")["stdout"])
        self.list_calls = 0
        self.inspect_calls: list[tuple[str, str | None]] = []
        self.sandbox_inspect_calls: list[str] = []
        self.add_calls: list[list[str]] = []
        self.remove_calls: list[str] = []
        self.load_calls: list[tuple[str, str]] = []
        self.unload_calls: list[tuple[str, str]] = []

    def mcp_list(self, *, on_output: Any = None) -> list[dict[str, Any]]:
        del on_output
        self.list_calls += 1
        if self.list_error is not None:
            raise self.list_error
        return [dict(server) for server in self.servers]

    def mcp_inspect(
        self, name: str, *, sandbox: str | None = None, on_output: Any = None
    ) -> dict[str, Any] | None:
        del on_output
        self.inspect_calls.append((name, sandbox))
        if self.inspect_server_error is not None:
            raise self.inspect_server_error
        for server in self.servers:
            if server["name"] == name:
                return dict(server)
        return None

    def mcp_add(self, args: Sequence[str], *, on_output: Any = None) -> str:
        del on_output
        items = list(args)
        self.add_calls.append(items)
        if self.fail_add:
            raise _failure("add", items)
        if not self.keep_add:
            name = items[2]
            url = items[items.index("--url") + 1] if "--url" in items else None
            command = items[items.index("--command") + 1] if "--command" in items else None
            self.servers.append(
                {
                    "name": name,
                    "transport": "url" if url else "command",
                    "url": url,
                    "command": command,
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
        return self.add_output

    def mcp_remove(self, name: str, *, on_output: Any = None) -> str:
        del on_output
        self.remove_calls.append(name)
        if self.fail_remove:
            raise _failure("rm", mcp_remove_args(name))
        if not self.keep_remove:
            self.servers = [server for server in self.servers if server["name"] != name]
        return self.remove_output

    def mcp_load(self, name: str, sandbox: str, *, on_output: Any = None) -> str:
        del on_output
        self.load_calls.append((name, sandbox))
        if self.fail_load:
            raise _failure("load", mcp_load_args(name, sandbox))
        if not self.keep_load and sandbox in self.infos:
            info = self.infos[sandbox]
            info.mcp_servers = [*info.mcp_servers, name]
        return self.load_output

    def mcp_unload(self, name: str, sandbox: str, *, on_output: Any = None) -> str:
        del on_output
        self.unload_calls.append((name, sandbox))
        if self.fail_unload:
            raise _failure("unload", mcp_unload_args(name, sandbox))
        if not self.keep_unload and sandbox in self.infos:
            info = self.infos[sandbox]
            info.mcp_servers = [item for item in info.mcp_servers if item != name]
        return self.unload_output

    def mcp_auth_status(self, name: str, *, on_output: Any = None) -> dict[str, Any] | None:
        del name, on_output
        return None

    def mcp_auth_remove(self, name: str, *, on_output: Any = None) -> str:
        del name, on_output
        return ""

    def inspect(self, name: str, *, on_output: Any = None) -> SandboxInfo:
        del on_output
        self.sandbox_inspect_calls.append(name)
        if self.sandbox_error is not None:
            raise self.sandbox_error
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


def _service(
    tmp_path: Path, client: Any, *, client_present: bool = True
) -> tuple[McpService, OperationEngine]:
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )
    api = cast(SbxApi, client) if client_present and client is not None else None
    return McpService(client=api, engine=engine), engine


def _body(**overrides: Any) -> McpServerBody:
    values: dict[str, Any] = {
        "name": "new-server",
        "url": "https://new.example.test/mcp",
    }
    values.update(overrides)
    return McpServerBody(**values)


# --- проверка тела и отсутствие клиента --------------------------------------


def test_validate_body_cases() -> None:
    validate_body(_body())
    validate_body(
        McpServerBody(
            name="local-fs",
            command="node",
            args=["server.js"],
            working_dir="/srv/data",
        )
    )

    with pytest.raises(CodeError) as reserved:
        validate_body(_body(name="none"))
    assert reserved.value.body.code == "mcp.name_invalid"
    assert reserved.value.body.params == {"name": "none"}

    with pytest.raises(CodeError) as reserved_upper:
        validate_body(_body(name="NONE"))
    assert reserved_upper.value.body.code == "mcp.name_invalid"
    assert reserved_upper.value.body.params == {"name": "NONE"}

    with pytest.raises(CodeError) as required:
        validate_body(McpServerBody(name="empty"))
    assert required.value.body.code == "mcp.target_required"

    with pytest.raises(CodeError) as ambiguous:
        validate_body(
            McpServerBody(
                name="both",
                url="https://both.example.test/mcp",
                command="node",
            )
        )
    assert ambiguous.value.body.code == "mcp.target_ambiguous"

    with pytest.raises(CodeError) as dir_without_command:
        validate_body(
            McpServerBody(
                name="url-with-dir",
                url="https://dir.example.test/mcp",
                working_dir="/srv/data",
            )
        )
    assert dir_without_command.value.body.code == "mcp.dir_without_command"


def test_service_without_client_reports_no_sbx(tmp_path: Path) -> None:
    service, _engine = _service(tmp_path, None, client_present=False)
    calls: list[Any] = [
        lambda: service.list(),
        lambda: service.detail("remote"),
        lambda: service.submit_add(_body()),
        lambda: service.submit_remove("remote"),
        lambda: service.submit_load("remote", "running-sbx"),
        lambda: service.submit_unload("remote", "running-sbx"),
    ]
    for call in calls:
        with pytest.raises(CodeError) as error:
            call()
        assert error.value.body.code == "system.no_sbx"


# --- чтения -------------------------------------------------------------------


def test_list_maps_views_and_errors(tmp_path: Path) -> None:
    client = StubMcp()
    service, _engine = _service(tmp_path, client)
    views = service.list()
    assert [view.name for view in views] == ["remote", "files"]
    remote = views[0]
    assert remote.name == "remote"
    assert remote.transport == "url"
    assert remote.endpoint == "https://mcp.example.test/mcp"
    assert remote.url == "https://mcp.example.test/mcp"
    assert remote.requires_oauth is True
    assert remote.auth_status == "unauthorized"
    assert remote.usable is False
    assert remote.next_step == "sbx mcp auth remote"
    assert remote.sandbox_identity_headers is True
    assert remote.sandbox == "dotnet10"
    assert remote.source == "local"
    assert remote.headers[0].name == "Authorization"
    assert remote.headers[0].value == "Bearer ${token}"
    assert remote.headers[0].secret_set is True
    files = views[1]
    assert files.transport == "command"
    assert files.command == "npx"
    assert files.args == ["@modelcontextprotocol/server-filesystem"]
    assert files.endpoint == "npx @modelcontextprotocol/server-filesystem"
    assert files.working_dir == "/data"
    assert files.usable is True

    client.list_error = SbxError("mcp.unparsable", {"what": "mcp ls"}, "bad list")
    with pytest.raises(SbxError) as unparsable:
        service.list()
    assert unparsable.value.body.code == "mcp.unparsable"

    client.list_error = SbxError(
        "sbx.command_failed",
        {"args": ["mcp", "ls", "--json"], "exitCode": 1},
        "mcp ls failed",
        exit_code=1,
    )
    with pytest.raises(CodeError) as unavailable:
        service.list()
    assert unavailable.value.body.code == "mcp.list_unavailable"
    assert unavailable.value.body.params == {"exitCode": 1}


def test_detail_returns_card_and_not_found(tmp_path: Path) -> None:
    client = StubMcp()
    service, _engine = _service(tmp_path, client)
    card = service.detail("remote", sandbox="dotnet10")
    assert card.name == "remote"
    assert card.description == "Remote server"
    assert card.local is False
    assert card.oauth_authorization_server == "https://auth.example.test/metadata"
    assert card.client_id == "client-1"
    assert card.scopes == ["read", "write"]
    assert card.resource == "https://api.example.test/mcp"
    assert client.inspect_calls == [("remote", "dotnet10")]

    with pytest.raises(CodeError) as missing:
        service.detail("ghost")
    assert missing.value.body.code == "mcp.not_found"
    assert missing.value.body.params == {"name": "ghost"}

    client.inspect_server_error = SbxError(
        "sbx.command_failed",
        {"args": ["mcp", "inspect", "remote", "--json"], "exitCode": 2},
        "mcp inspect failed",
        exit_code=2,
    )
    with pytest.raises(CodeError) as failed:
        service.detail("remote")
    assert failed.value.body.code == "mcp.inspect_failed"
    assert failed.value.body.params == {"exitCode": 2}


# --- операции: добавление -----------------------------------------------------


async def test_add_success_has_three_steps_and_output(tmp_path: Path) -> None:
    client = StubMcp()
    service, engine = _service(tmp_path, client)
    body = _body(
        args=["--one"],
        headers=["Accept: application/json"],
        sandbox_identity_headers=True,
        local=True,
        client_id="client-1",
        oauth_authorization_server="https://auth.example.test/metadata",
        scopes=["read"],
        resource="https://api.example.test/mcp",
        skip_ssrf_check=True,
    )
    op = service.submit_add(body)
    assert op.type == "mcp.add"
    assert op.object == "new-server"
    assert op.queue_class == "mcp"
    assert op.title.code == "op.mcp.add"
    assert op.title.params == {"name": "new-server"}
    assert op.cancellable is True

    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "command", "verify"]
    assert [step.title.code for step in done.steps] == [
        "step.mcp.check",
        "step.mcp.command",
        "step.mcp.verify",
    ]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert done.steps[0].detail == {"name": "new-server", "transport": "url"}
    assert client.add_calls == [mcp_add_args(body)]
    assert any(server["name"] == "new-server" for server in client.servers)
    assert 'Registered MCP server "example"' in engine.logs.read_text(done.id)


async def test_add_trims_output_to_400_chars(tmp_path: Path) -> None:
    client = StubMcp()
    client.add_output = "A" * 500 + "\n"
    service, engine = _service(tmp_path, client)
    op = service.submit_add(_body())
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    log = engine.logs.read_text(done.id)
    assert "A" * 400 in log
    assert "A" * 401 not in log


async def test_add_command_failure_and_verify_failure(tmp_path: Path) -> None:
    client = StubMcp()
    client.fail_add = True
    service, engine = _service(tmp_path, client)
    failed_op = service.submit_add(_body())
    failed = await engine.wait_terminal(failed_op.id)
    assert failed.status is OperationStatus.FAILED
    assert failed.error is not None
    assert failed.error.code == "mcp.add_failed"
    assert failed.error.params == {"exitCode": 1}
    assert [step.id for step in failed.steps] == ["check", "command"]
    assert failed.steps[-1].status is StepStatus.FAILED

    client.fail_add = False
    client.keep_add = True
    verify_op = service.submit_add(_body(name="missing-after-add"))
    verify_failed = await engine.wait_terminal(verify_op.id)
    assert verify_failed.status is OperationStatus.FAILED
    assert verify_failed.error is not None
    assert verify_failed.error.code == "mcp.add_failed"
    assert verify_failed.error.params == {"exitCode": 0}
    assert [step.id for step in verify_failed.steps] == ["check", "command", "verify"]
    assert verify_failed.steps[-1].status is StepStatus.FAILED


# --- операции: удаление -------------------------------------------------------


async def test_remove_success_and_failures(tmp_path: Path) -> None:
    client = StubMcp()
    service, engine = _service(tmp_path, client)
    op = service.submit_remove("remote")
    assert op.type == "mcp.remove"
    assert op.object == "remote"
    assert op.queue_class == "mcp"
    assert op.title.code == "op.mcp.remove"
    assert op.title.params == {"name": "remote"}
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "command", "verify"]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert client.remove_calls == ["remote"]
    assert [server["name"] for server in client.servers] == ["files"]

    missing_op = service.submit_remove("ghost")
    missing = await engine.wait_terminal(missing_op.id)
    assert missing.status is OperationStatus.FAILED
    assert missing.error is not None
    assert missing.error.code == "mcp.not_found"
    assert missing.error.params == {"name": "ghost"}
    assert [step.id for step in missing.steps] == ["check"]
    assert client.remove_calls == ["remote"]

    client.servers = [dict(COMMAND_SERVER)]
    client.fail_remove = True
    command_op = service.submit_remove("files")
    command_failed = await engine.wait_terminal(command_op.id)
    assert command_failed.status is OperationStatus.FAILED
    assert command_failed.error is not None
    assert command_failed.error.code == "mcp.remove_failed"
    assert command_failed.error.params == {"exitCode": 1}
    assert [step.id for step in command_failed.steps] == ["check", "command"]

    client.fail_remove = False
    client.keep_remove = True
    verify_op = service.submit_remove("files")
    verify_failed = await engine.wait_terminal(verify_op.id)
    assert verify_failed.status is OperationStatus.FAILED
    assert verify_failed.error is not None
    assert verify_failed.error.code == "mcp.remove_failed"
    assert verify_failed.error.params == {"exitCode": 0}
    assert verify_failed.steps[-1].status is StepStatus.FAILED


# --- операции: подключение и отключение ---------------------------------------


async def test_load_success_and_failures(tmp_path: Path) -> None:
    client = StubMcp()
    service, engine = _service(tmp_path, client)
    op = service.submit_load("remote", "running-sbx")
    assert op.type == "mcp.load"
    assert op.object == "running-sbx"
    assert op.queue_class == "sandbox:running-sbx"
    assert op.title.code == "op.mcp.load"
    assert op.title.params == {"name": "remote", "sandbox": "running-sbx"}
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "command", "verify"]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert client.load_calls == [("remote", "running-sbx")]
    assert "remote" in client.infos["running-sbx"].mcp_servers

    missing_server = service.submit_load("ghost", "running-sbx")
    missing = await engine.wait_terminal(missing_server.id)
    assert missing.status is OperationStatus.FAILED
    assert missing.error is not None
    assert missing.error.code == "mcp.not_found"
    assert missing.error.params == {"name": "ghost"}
    assert [step.id for step in missing.steps] == ["check"]

    missing_sandbox = service.submit_load("remote", "no-such-sbx")
    sandbox = await engine.wait_terminal(missing_sandbox.id)
    assert sandbox.status is OperationStatus.FAILED
    assert sandbox.error is not None
    assert sandbox.error.code == "sandbox.not_found"
    assert sandbox.error.params == {"name": "no-such-sbx"}

    client.fail_load = True
    command_op = service.submit_load("remote", "running-sbx")
    command_failed = await engine.wait_terminal(command_op.id)
    assert command_failed.status is OperationStatus.FAILED
    assert command_failed.error is not None
    assert command_failed.error.code == "mcp.load_failed"
    assert command_failed.error.params == {"exitCode": 1}
    assert [step.id for step in command_failed.steps] == ["check", "command"]

    client.fail_load = False
    client.keep_load = True
    verify_op = service.submit_load("remote", "stopped-sbx")
    verify_failed = await engine.wait_terminal(verify_op.id)
    assert verify_failed.status is OperationStatus.FAILED
    assert verify_failed.error is not None
    assert verify_failed.error.code == "mcp.load_failed"
    assert verify_failed.error.params == {"exitCode": 0}
    assert verify_failed.steps[-1].status is StepStatus.FAILED


async def test_unload_success_and_failures(tmp_path: Path) -> None:
    client = StubMcp()
    client.infos["running-sbx"].mcp_servers = ["remote"]
    service, engine = _service(tmp_path, client)
    op = service.submit_unload("remote", "running-sbx")
    assert op.type == "mcp.unload"
    assert op.object == "running-sbx"
    assert op.queue_class == "sandbox:running-sbx"
    assert op.title.code == "op.mcp.unload"
    assert op.title.params == {"name": "remote", "sandbox": "running-sbx"}
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "command", "verify"]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert client.unload_calls == [("remote", "running-sbx")]
    assert client.infos["running-sbx"].mcp_servers == []

    stopped_op = service.submit_unload("remote", "stopped-sbx")
    stopped = await engine.wait_terminal(stopped_op.id)
    assert stopped.status is OperationStatus.FAILED
    assert stopped.error is not None
    assert stopped.error.code == "mcp.sandbox_not_running"
    assert stopped.error.params == {"name": "stopped-sbx", "state": "stopped"}
    assert [step.id for step in stopped.steps] == ["check"]
    assert client.unload_calls == [("remote", "running-sbx")]

    missing_server = service.submit_unload("ghost", "running-sbx")
    missing = await engine.wait_terminal(missing_server.id)
    assert missing.status is OperationStatus.FAILED
    assert missing.error is not None
    assert missing.error.code == "mcp.not_found"
    assert missing.error.params == {"name": "ghost"}

    missing_sandbox = service.submit_unload("remote", "no-such-sbx")
    sandbox = await engine.wait_terminal(missing_sandbox.id)
    assert sandbox.status is OperationStatus.FAILED
    assert sandbox.error is not None
    assert sandbox.error.code == "sandbox.not_found"
    assert sandbox.error.params == {"name": "no-such-sbx"}

    client.infos["running-sbx"].mcp_servers = ["remote"]
    client.fail_unload = True
    command_op = service.submit_unload("remote", "running-sbx")
    command_failed = await engine.wait_terminal(command_op.id)
    assert command_failed.status is OperationStatus.FAILED
    assert command_failed.error is not None
    assert command_failed.error.code == "mcp.unload_failed"
    assert command_failed.error.params == {"exitCode": 1}
    assert [step.id for step in command_failed.steps] == ["check", "command"]

    client.fail_unload = False
    client.keep_unload = True
    verify_op = service.submit_unload("remote", "running-sbx")
    verify_failed = await engine.wait_terminal(verify_op.id)
    assert verify_failed.status is OperationStatus.FAILED
    assert verify_failed.error is not None
    assert verify_failed.error.code == "mcp.unload_failed"
    assert verify_failed.error.params == {"exitCode": 0}
    assert verify_failed.steps[-1].status is StepStatus.FAILED


# --- демо-режим ---------------------------------------------------------------


async def test_demo_mutating_operations_refuse_demo_no_record(tmp_path: Path) -> None:
    fake = FakeSbx(RecordStore(FIXTURES))
    service, engine = _service(tmp_path, fake)
    cases: list[tuple[str, Any]] = [
        ("mcp.add", lambda: service.submit_add(_body())),
        ("mcp.remove", lambda: service.submit_remove("demo-remote")),
        ("mcp.load", lambda: service.submit_load("demo-remote", "demo-tls")),
        ("mcp.unload", lambda: service.submit_unload("demo-remote", "demo-tls")),
    ]
    for expected_type, submit in cases:
        op = submit()
        assert op.type == expected_type
        done = await engine.wait_terminal(op.id)
        assert done.status is OperationStatus.FAILED, expected_type
        assert done.error is not None
        assert done.error.code == "sbx.demo_no_record", expected_type
        assert [step.id for step in done.steps] == ["check", "command"], expected_type
        assert done.steps[-1].status is StepStatus.FAILED
