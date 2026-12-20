"""Служба авторизации OAuth MCP-серверов: состояние, вход, удаление (T-3.7.7)."""

from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.mcp.oauth import DemoMcpOauthSource, McpOauthOutcome, McpOauthSource
from sbx_studio.mcp.service import McpOAuthService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber

OAUTH_URL = "https://auth.example.test/oauth/authorize?code=abc123"
SERVER = "demo-remote"
FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


class StubClient:
    """Клиент в памяти: список серверов, статусы авторизации, команда удаления."""

    def __init__(
        self,
        names: Sequence[str] = (SERVER,),
        *,
        statuses: dict[str, dict[str, Any] | None] | None = None,
    ) -> None:
        self.names = list(names)
        self.statuses: dict[str, dict[str, Any] | None] = (
            statuses if statuses is not None else {SERVER: {"status": "unauthorized"}}
        )
        self.list_calls = 0
        self.status_calls: list[str] = []
        self.remove_calls: list[str] = []
        self.list_failure: SbxError | None = None
        self.status_failure: SbxError | None = None
        self.remove_failure: SbxError | None = None
        self.remove_keeps_status = False

    def mcp_list(self) -> list[Any]:
        self.list_calls += 1
        if self.list_failure is not None:
            raise self.list_failure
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
        if not self.remove_keeps_status:
            self.statuses[name] = {"status": "unauthorized"}
        return f"Removed OAuth credentials for {name}"

    def cancel_active(self) -> int:
        return 0


class FakeSource:
    """Источник сеансов: ссылка, код выхода, причина, блокировка до отмены."""

    def __init__(
        self,
        *,
        url: str | None = OAUTH_URL,
        exit_code: int | None = 0,
        reason: str | None = None,
        block: bool = False,
        raises: Exception | None = None,
        authorize: Callable[[], None] | None = None,
    ) -> None:
        self.url = url
        self.exit_code = exit_code
        self.reason = reason
        self.block = block
        self.raises = raises
        self.authorize = authorize
        self.opened = threading.Event()
        self.release = threading.Event()
        self.saw_cancel = threading.Event()
        self.calls: list[dict[str, Any]] = []

    def run(
        self,
        name: str,
        scopes: Sequence[str],
        no_scope: bool,
        *,
        timeout: float = 300.0,
        on_output: Callable[[str], None] | None = None,
        on_url: Callable[[str], None] | None = None,
        cancel: threading.Event | None = None,
    ) -> McpOauthOutcome:
        del timeout, on_output
        self.calls.append({"name": name, "scopes": list(scopes), "no_scope": no_scope})
        self.opened.set()
        if self.raises is not None:
            raise self.raises
        if self.url is not None and on_url is not None:
            on_url(self.url)
        if self.block:
            while not self.release.is_set():
                if cancel is not None and cancel.is_set():
                    self.saw_cancel.set()
                    return McpOauthOutcome(exit_code=None, reason="cancelled")
                time.sleep(0.01)
            if self.authorize is not None:
                self.authorize()
            return McpOauthOutcome(exit_code=self.exit_code, reason=self.reason)
        if self.reason is None and self.exit_code in (0, None) and self.authorize is not None:
            self.authorize()
        return McpOauthOutcome(exit_code=self.exit_code, reason=self.reason)


def _engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=4.0,
    )


def _service(
    tmp_path: Path,
    stub: StubClient | None = None,
    *,
    source: McpOauthSource | None = None,
    connect: bool = True,
) -> tuple[McpOAuthService, StubClient, OperationEngine]:
    engine = _engine(tmp_path)
    client_stub = stub if stub is not None else StubClient()
    client = cast(SbxApi, client_stub) if connect else None
    service = McpOAuthService(client=client, engine=engine, oauth_source=source)
    return service, client_stub, engine


def _authorized(stub: StubClient, name: str = SERVER) -> Callable[[], None]:
    def apply() -> None:
        stub.statuses[name] = {"status": "authorized"}

    return apply


# --- состояние ---------------------------------------------------------------


def test_status_success_builds_view(tmp_path: Path) -> None:
    stub = StubClient(
        statuses={
            SERVER: {
                "status": "authorized",
                "scopes_granted": ["read", "write"],
                "scopes_requested": "read write",
                "scopes_supported": ["read", "write", "admin"],
                "next_step": "sbx mcp auth demo-remote",
            }
        }
    )
    service, *_ = _service(tmp_path, stub)

    view = service.status(SERVER)

    assert view.status == "authorized"
    assert view.scopes_granted == ["read", "write"]
    assert view.scopes_requested == ["read", "write"]
    assert view.scopes_supported == ["read", "write", "admin"]
    assert view.next_step == "sbx mcp auth demo-remote"
    assert stub.status_calls == [SERVER]


def test_status_unknown_or_missing_fields(tmp_path: Path) -> None:
    stub = StubClient(statuses={SERVER: {"status": "weird"}})
    service, *_ = _service(tmp_path, stub)
    view = service.status(SERVER)
    assert view.status == "unknown"
    assert view.scopes_granted == []
    assert view.next_step is None


def test_status_not_found(tmp_path: Path) -> None:
    stub = StubClient(statuses={})
    service, *_ = _service(tmp_path, stub)
    with pytest.raises(CodeError) as caught:
        service.status(SERVER)
    assert caught.value.body.code == "mcp.not_found"
    assert caught.value.body.params == {"name": SERVER}


def test_status_cli_failure(tmp_path: Path) -> None:
    stub = StubClient()
    stub.status_failure = SbxError(
        "sbx.command_failed",
        {"args": ["mcp", "auth", "status", SERVER, "--format", "json"], "exitCode": 2},
        "mcp auth status failed",
        exit_code=2,
    )
    service, *_ = _service(tmp_path, stub)
    with pytest.raises(CodeError) as caught:
        service.status(SERVER)
    assert caught.value.body.code == "mcp.auth_status_unavailable"
    assert caught.value.body.params == {"exitCode": 2}


def test_status_without_client(tmp_path: Path) -> None:
    service, *_ = _service(tmp_path, connect=False)
    with pytest.raises(CodeError) as caught:
        service.status(SERVER)
    assert caught.value.body.code == "system.no_sbx"


# --- вход OAuth --------------------------------------------------------------


async def test_submit_auth_success_puts_url_into_start_step(tmp_path: Path) -> None:
    stub = StubClient()
    source = FakeSource(authorize=_authorized(stub))
    service, _stub, engine = _service(tmp_path, stub, source=source)

    op = await service.submit_auth(SERVER, ["read"], False)
    assert op.type == "mcp.auth"
    assert op.title.code == "op.mcp.auth"
    assert op.title.params == {"name": SERVER}
    assert op.object == SERVER
    done = await engine.wait_terminal(op.id, timeout=10.0)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["start", "wait", "verify"]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert done.steps[0].detail == {"url": OAUTH_URL}
    assert source.calls == [{"name": SERVER, "scopes": ["read"], "no_scope": False}]
    # Ссылка — одной строкой в журнале; вывода терминала в журнале нет.
    log_lines = [line.text for line in engine.logs.read(op.id).lines]
    assert f"authorization url: {OAUTH_URL}" in log_lines
    assert stub.status_calls == [SERVER]


async def test_submit_auth_passes_no_scope_and_empty_scopes(tmp_path: Path) -> None:
    stub = StubClient()
    source = FakeSource(url=None, exit_code=0, authorize=_authorized(stub))
    service, _stub, engine = _service(tmp_path, stub, source=source)

    op = await service.submit_auth(SERVER, [], True)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.SUCCEEDED
    assert source.calls == [{"name": SERVER, "scopes": [], "no_scope": True}]
    assert "url" not in done.steps[0].detail


async def test_submit_auth_not_found(tmp_path: Path) -> None:
    stub = StubClient(names=["other"])
    source = FakeSource()
    service, _stub, _engine = _service(tmp_path, stub, source=source)
    with pytest.raises(CodeError) as caught:
        await service.submit_auth(SERVER, [], False)
    assert caught.value.body.code == "mcp.not_found"
    assert caught.value.body.params == {"name": SERVER}
    assert source.calls == []


async def test_submit_auth_already_running_and_released_after_cancel(tmp_path: Path) -> None:
    stub = StubClient()
    source = FakeSource(block=True)
    service, _stub, engine = _service(tmp_path, stub, source=source)

    first = await service.submit_auth(SERVER, [], False)
    await asyncio.to_thread(source.opened.wait, 2.0)
    with pytest.raises(CodeError) as caught:
        await service.submit_auth(SERVER, [], False)
    assert caught.value.body.code == "mcp.auth_running"
    assert caught.value.body.params == {"name": SERVER}

    engine.cancel(first.id)
    done = await engine.wait_terminal(first.id, timeout=10.0)
    assert done.status is OperationStatus.INTERRUPTED
    assert source.saw_cancel.is_set()

    source.block = False
    source.release.set()
    stub.statuses[SERVER] = {"status": "authorized"}
    second = await service.submit_auth(SERVER, [], False)
    done_second = await engine.wait_terminal(second.id, timeout=10.0)
    assert done_second.status is OperationStatus.SUCCEEDED


async def test_submit_auth_demo_refusal_fails_operation(tmp_path: Path) -> None:
    # Демо-отказ — из источника сеанса внутри операции, а не до её подачи.
    stub = StubClient()
    service, _stub, engine = _service(tmp_path, stub, source=DemoMcpOauthSource())

    op = await service.submit_auth(SERVER, ["read"], False)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sbx.demo_no_record"
    assert done.error.params == {"args": ["mcp", "auth", SERVER, "--scope", "read"]}
    assert done.steps[0].id == "start"
    assert done.steps[0].status is StepStatus.FAILED
    assert stub.status_calls == []


async def test_submit_auth_timeout_fails_wait_step(tmp_path: Path) -> None:
    stub = StubClient()
    source = FakeSource(url=OAUTH_URL, exit_code=None, reason="timeout")
    service, _stub, engine = _service(tmp_path, stub, source=source)

    op = await service.submit_auth(SERVER, [], False)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "mcp.auth_failed"
    assert done.error.params == {"reason": "timeout"}
    assert [step.id for step in done.steps] == ["start", "wait"]
    assert done.steps[0].status is StepStatus.SUCCEEDED
    assert done.steps[0].detail == {"url": OAUTH_URL}
    assert done.steps[1].status is StepStatus.FAILED


async def test_submit_auth_timeout_without_url_fails_start_step(tmp_path: Path) -> None:
    stub = StubClient()
    source = FakeSource(url=None, exit_code=None, reason="timeout")
    service, _stub, engine = _service(tmp_path, stub, source=source)

    op = await service.submit_auth(SERVER, [], False)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None and done.error.params == {"reason": "timeout"}
    assert [step.id for step in done.steps] == ["start"]
    assert done.steps[0].status is StepStatus.FAILED


async def test_submit_auth_cancelled_outcome_passes_sbx_cancelled(tmp_path: Path) -> None:
    stub = StubClient()
    source = FakeSource(url=None, exit_code=None, reason="cancelled")
    service, _stub, engine = _service(tmp_path, stub, source=source)

    op = await service.submit_auth(SERVER, [], False)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sbx.cancelled"
    assert done.steps[0].status is StepStatus.FAILED


async def test_submit_auth_cancellation_sets_abort_and_closes(tmp_path: Path) -> None:
    stub = StubClient()
    source = FakeSource(block=True)
    service, _stub, engine = _service(tmp_path, stub, source=source)

    op = await service.submit_auth(SERVER, [], False)
    await asyncio.to_thread(source.opened.wait, 2.0)
    engine.cancel(op.id)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.INTERRUPTED
    assert source.saw_cancel.is_set()


async def test_submit_auth_nonzero_exit_code_fails_with_reason(tmp_path: Path) -> None:
    stub = StubClient()
    source = FakeSource(url=OAUTH_URL, exit_code=7)
    service, _stub, engine = _service(tmp_path, stub, source=source)

    op = await service.submit_auth(SERVER, [], False)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "mcp.auth_failed"
    assert done.error.params == {"reason": "exit 7"}
    assert [step.id for step in done.steps] == ["start", "wait"]
    assert done.steps[0].status is StepStatus.SUCCEEDED
    assert done.steps[1].status is StepStatus.FAILED


async def test_submit_auth_not_authorized_after_session_fails_verify(tmp_path: Path) -> None:
    stub = StubClient()  # статус остаётся unauthorized
    source = FakeSource(url=None, exit_code=0)
    service, _stub, engine = _service(tmp_path, stub, source=source)

    op = await service.submit_auth(SERVER, [], False)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "mcp.auth_failed"
    assert done.error.params == {"reason": "not authorized"}
    assert [step.id for step in done.steps] == ["start", "wait", "verify"]
    assert done.steps[2].status is StepStatus.FAILED


async def test_submit_auth_without_source_fails_start(tmp_path: Path) -> None:
    stub = StubClient()
    service, _stub, engine = _service(tmp_path, stub, source=None)

    op = await service.submit_auth(SERVER, [], False)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "mcp.auth_failed"
    assert done.error.params == {"reason": "launch"}
    assert done.steps[0].id == "start" and done.steps[0].status is StepStatus.FAILED


async def test_submit_auth_source_error_fails_start(tmp_path: Path) -> None:
    stub = StubClient()
    source = FakeSource(raises=SbxError("sbx.demo_no_record", {"args": []}, "demo refusal"))
    service, _stub, engine = _service(tmp_path, stub, source=source)

    op = await service.submit_auth(SERVER, [], False)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sbx.demo_no_record"
    assert done.steps[0].status is StepStatus.FAILED


async def test_submit_auth_without_client(tmp_path: Path) -> None:
    service, *_ = _service(tmp_path, connect=False)
    with pytest.raises(CodeError) as caught:
        await service.submit_auth(SERVER, [], False)
    assert caught.value.body.code == "system.no_sbx"


def test_set_oauth_source_replaces_source(tmp_path: Path) -> None:
    service, *_ = _service(tmp_path, source=None)
    assert service.oauth_source is None
    source = FakeSource()
    service.set_oauth_source(source)
    assert service.oauth_source is source


def test_build_mcp_part_wires_oauth_source(tmp_path: Path) -> None:
    from sbx_studio.app.mcp_part import build_mcp_part
    from sbx_studio.mcp.oauth import SbxMcpOauthSource
    from sbx_studio.platform.processes import ProcessRunner
    from sbx_studio.sbx.client import SbxClient
    from sbx_studio.sbx.fake import FakeSbx
    from sbx_studio.sbx.fixtures import RecordStore

    engine = _engine(tmp_path)
    real = SbxClient(
        runner=cast(ProcessRunner, object()),
        executable=["python", "fake_sbx.py"],
    )
    real_part = build_mcp_part(real, engine=engine)
    real_source = real_part.oauth.oauth_source
    assert isinstance(real_source, SbxMcpOauthSource)
    assert real_source.oauth_args(SERVER) == [
        "python",
        "fake_sbx.py",
        "mcp",
        "auth",
        SERVER,
    ]

    fake_part = build_mcp_part(FakeSbx(RecordStore(FIXTURES)), engine=engine)
    assert isinstance(fake_part.oauth.oauth_source, DemoMcpOauthSource)

    none_part = build_mcp_part(None, engine=engine)
    assert none_part.oauth.oauth_source is None


# --- удаление авторизации ----------------------------------------------------


async def test_submit_remove_success_logs_command_and_output(tmp_path: Path) -> None:
    stub = StubClient(statuses={SERVER: {"status": "authorized"}})
    service, _stub, engine = _service(tmp_path, stub)

    op = service.submit_remove(SERVER)
    assert op.type == "mcp.auth_remove"
    assert op.title.code == "op.mcp.auth_remove"
    assert op.title.params == {"name": SERVER}
    assert op.object == SERVER
    done = await engine.wait_terminal(op.id, timeout=10.0)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "command", "verify"]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert stub.remove_calls == [SERVER]
    log_lines = [line.text for line in engine.logs.read(op.id).lines]
    assert f"command: sbx mcp auth rm {SERVER} --force" in log_lines
    assert f"Removed OAuth credentials for {SERVER}" in log_lines


async def test_submit_remove_not_found_fails_check(tmp_path: Path) -> None:
    stub = StubClient(names=["other"])
    service, _stub, engine = _service(tmp_path, stub)

    op = service.submit_remove(SERVER)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "mcp.not_found"
    assert done.error.params == {"name": SERVER}
    assert [step.id for step in done.steps] == ["check"]
    assert done.steps[0].status is StepStatus.FAILED
    assert stub.remove_calls == []


async def test_submit_remove_command_failure_maps_to_remove_failed(tmp_path: Path) -> None:
    stub = StubClient()
    stub.remove_failure = SbxError(
        "sbx.command_failed",
        {"args": ["mcp", "auth", "rm", SERVER, "--force"], "exitCode": 1},
        "mcp auth rm failed",
        exit_code=1,
    )
    service, _stub, engine = _service(tmp_path, stub)

    op = service.submit_remove(SERVER)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "mcp.auth_remove_failed"
    assert done.error.params == {"exitCode": 1}
    assert done.steps[1].id == "command" and done.steps[1].status is StepStatus.FAILED


async def test_submit_remove_demo_refusal_passes_as_is(tmp_path: Path) -> None:
    stub = StubClient()
    stub.remove_failure = SbxError(
        "sbx.demo_no_record",
        {"args": ["mcp", "auth", "rm", SERVER, "--force"]},
        "fake sbx: demo refusal",
    )
    service, _stub, engine = _service(tmp_path, stub)

    op = service.submit_remove(SERVER)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sbx.demo_no_record"
    assert done.steps[1].status is StepStatus.FAILED


async def test_submit_remove_still_authorized_fails_verify(tmp_path: Path) -> None:
    stub = StubClient(statuses={SERVER: {"status": "authorized"}})
    stub.remove_keeps_status = True
    service, _stub, engine = _service(tmp_path, stub)

    op = service.submit_remove(SERVER)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "mcp.auth_remove_failed"
    assert done.steps[2].id == "verify" and done.steps[2].status is StepStatus.FAILED


async def test_submit_remove_without_client(tmp_path: Path) -> None:
    service, *_ = _service(tmp_path, connect=False)
    with pytest.raises(CodeError) as caught:
        service.submit_remove(SERVER)
    assert caught.value.body.code == "system.no_sbx"
