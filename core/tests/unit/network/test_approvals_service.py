"""Служба входящих разрешений: список, карточка, ответ со шагами и кодами исхода."""

from __future__ import annotations

from pathlib import Path
from typing import cast

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.network.approvals import ApprovalsService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.approvals import ApprovalOptionRecord, ApprovalRecord
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber

ID = "network:demo-1"


def _record(
    approval_id: str = ID,
    *,
    options: tuple[str, ...] = ("allow", "dismiss"),
    sandbox: str = "web",
) -> ApprovalRecord:
    return ApprovalRecord(
        id=approval_id,
        sandbox=sandbox,
        title="api.example.com:443",
        detail="approval required by policy",
        options=[ApprovalOptionRecord(id=name, label=name) for name in options],
    )


class StubClient:
    """Подменённый клиент: список в памяти, карточка и ответ — по сценарию."""

    def __init__(self, pending: list[ApprovalRecord] | None = None) -> None:
        self.pending = list(pending) if pending is not None else [_record()]
        self.detail_outcome: SbxError | ApprovalRecord | None = None
        self.respond_error: SbxError | None = None
        self.calls: list[tuple[object, ...]] = []
        self.cancelled = 0

    def approval_list(self) -> list[ApprovalRecord]:
        self.calls.append(("ls",))
        return list(self.pending)

    def approval_detail(self, approval_id: str) -> ApprovalRecord:
        self.calls.append(("inspect", approval_id))
        if self.detail_outcome is None:
            for record in self.pending:
                if record.id == approval_id:
                    return record
            return _record(approval_id)
        if isinstance(self.detail_outcome, SbxError):
            raise self.detail_outcome
        return self.detail_outcome

    def approval_respond(self, approval_id: str, option: str) -> str:
        self.calls.append(("respond", approval_id, option))
        if self.respond_error is not None:
            raise self.respond_error
        self.pending = [record for record in self.pending if record.id != approval_id]
        return f"Response recorded: {option}."

    def cancel_active(self) -> int:
        self.cancelled += 1
        return 0


def _engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=0.2,
    )


def _service(tmp_path: Path, client: object | None) -> tuple[ApprovalsService, OperationEngine]:
    engine = _engine(tmp_path)
    service = ApprovalsService(
        client=cast(SbxApi, client) if client is not None else None, engine=engine
    )
    return service, engine


def test_list_maps_records_to_views(tmp_path: Path) -> None:
    client = StubClient([_record(), _record("network:demo-2", sandbox="other")])
    service, _engine_used = _service(tmp_path, client)

    views = service.list()

    assert [view.id for view in views] == [ID, "network:demo-2"]
    assert [view.sandbox for view in views] == ["web", "other"]
    assert [(o.id, o.label) for o in views[0].options] == [
        ("allow", "allow"),
        ("dismiss", "dismiss"),
    ]
    assert client.calls == [("ls",)]


def test_list_without_client_is_no_sbx(tmp_path: Path) -> None:
    service, _ = _service(tmp_path, None)
    with pytest.raises(CodeError) as excinfo:
        service.list()
    assert excinfo.value.body.code == "system.no_sbx"


def test_list_cli_failure_maps_to_unavailable(tmp_path: Path) -> None:
    client = StubClient()
    client.respond_error = None

    # Список читается тем же методом: подменим сбой через detail_outcome нельзя —
    # эмулируем сбой команды, подняв исключение из approval_list.
    def boom() -> list[ApprovalRecord]:
        raise SbxError("sbx.timeout", {"args": ["policy", "approval", "ls"]}, "timed out")

    client.approval_list = boom  # type: ignore[method-assign]
    service, _ = _service(tmp_path, client)
    with pytest.raises(CodeError) as excinfo:
        service.list()
    assert excinfo.value.body.code == "network.approval_unavailable"


def test_detail_maps_exit_one_to_not_found(tmp_path: Path) -> None:
    client = StubClient()
    client.detail_outcome = SbxError(
        "sbx.command_failed",
        {"args": ["policy", "approval", "inspect", "ghost"], "exitCode": 1},
        "inspect failed",
        exit_code=1,
    )
    service, _ = _service(tmp_path, client)
    with pytest.raises(CodeError) as excinfo:
        service.detail("ghost")
    assert excinfo.value.body.code == "network.approval_not_found"


def test_detail_crash_maps_to_unavailable_and_parse_passes_through(tmp_path: Path) -> None:
    client = StubClient()
    client.detail_outcome = SbxError("sbx.timeout", {"args": []}, "timed out")
    service, _ = _service(tmp_path, client)
    with pytest.raises(CodeError) as excinfo:
        service.detail(ID)
    assert excinfo.value.body.code == "network.approval_unavailable"

    client.detail_outcome = SbxError(
        "network.approval_unparsable", {"what": "approval"}, "bad item"
    )
    with pytest.raises(CodeError) as excinfo:
        service.detail(ID)
    # Код разбора сохраняется: интерфейс показывает свою формулировку.
    assert excinfo.value.body.code == "network.approval_unparsable"


def test_detail_returns_card_with_extras(tmp_path: Path) -> None:
    record = ApprovalRecord(
        id=ID,
        sandbox="web",
        title="GET api.example.com:443/v1",
        detail="approval required",
        options=[ApprovalOptionRecord(id="allow", label="Allow")],
        method="GET",
        path="/v1",
        protocol="tcp",
        resource_type="http",
        reason='approval required by policy "deny"',
        created_at="2026-12-20T10:00:00Z",
    )
    client = StubClient([record])
    service, _ = _service(tmp_path, client)

    card = service.detail(ID)

    assert card.method == "GET"
    assert card.path == "/v1"
    assert card.protocol == "tcp"
    assert card.resource_type == "http"
    assert card.reason == 'approval required by policy "deny"'
    assert card.created_at == "2026-12-20T10:00:00Z"


async def test_respond_succeeds_with_steps(tmp_path: Path) -> None:
    client = StubClient([_record()])
    service, engine = _service(tmp_path, client)

    operation = await service.submit_respond(ID, "allow")
    assert operation.type == "policy.approval"
    assert operation.queue_class == "policy"
    assert operation.object == "web"
    assert operation.title.code == "op.policy.approval"
    assert operation.title.params == {"sandbox": "web"}

    done = await engine.wait_terminal(operation.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["respond", "verify"]
    assert [step.status for step in done.steps] == [
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
    ]
    assert ("respond", ID, "allow") in client.calls
    assert client.pending == []  # после ответа запроса нет в списке


async def test_respond_unknown_option_is_400_before_cli(tmp_path: Path) -> None:
    client = StubClient([_record()])
    service, engine = _service(tmp_path, client)

    with pytest.raises(CodeError) as excinfo:
        await service.submit_respond(ID, "maybe")
    assert excinfo.value.body.code == "network.approval_option_unknown"
    assert excinfo.value.body.params == {"option": "maybe"}
    assert ("respond", ID, "maybe") not in client.calls
    assert engine.list(limit=10) == []  # операция не подавалась


async def test_respond_missing_request_is_404(tmp_path: Path) -> None:
    client = StubClient([])
    client.detail_outcome = SbxError(
        "sbx.command_failed", {"args": [], "exitCode": 1}, "not found", exit_code=1
    )
    service, engine = _service(tmp_path, client)

    with pytest.raises(CodeError) as excinfo:
        await service.submit_respond("network:ghost", "allow")
    assert excinfo.value.body.code == "network.approval_not_found"
    assert ("respond", "network:ghost", "allow") not in client.calls
    assert engine.list(limit=10) == []


async def test_respond_known_but_not_pending_is_409(tmp_path: Path) -> None:
    client = StubClient([])
    client.detail_outcome = _record()  # демону запрос известен, но не ждёт ответа
    service, engine = _service(tmp_path, client)

    with pytest.raises(CodeError) as excinfo:
        await service.submit_respond(ID, "allow")
    assert excinfo.value.body.code == "network.approval_expired"
    assert engine.list(limit=10) == []


async def test_respond_inspect_crash_is_unavailable(tmp_path: Path) -> None:
    client = StubClient([])
    client.detail_outcome = SbxError("sbx.timeout", {"args": []}, "timed out")
    service, _ = _service(tmp_path, client)

    with pytest.raises(CodeError) as excinfo:
        await service.submit_respond(ID, "allow")
    assert excinfo.value.body.code == "network.approval_unavailable"


async def test_respond_cli_failure_fails_operation_with_code(tmp_path: Path) -> None:
    client = StubClient([_record()])
    client.respond_error = SbxError(
        "sbx.command_failed", {"args": [], "exitCode": 1}, "respond refused", exit_code=1
    )
    service, engine = _service(tmp_path, client)

    operation = await service.submit_respond(ID, "allow")
    done = await engine.wait_terminal(operation.id)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "network.approval_respond_failed"
    assert done.error.params == {"exitCode": 1}
    assert done.steps[0].status is StepStatus.FAILED


async def test_respond_demo_refusal_keeps_demo_code(tmp_path: Path) -> None:
    client = StubClient([_record()])
    client.respond_error = SbxError(
        "sbx.demo_no_record", {"args": ["policy", "approval", "respond"]}, "demo"
    )
    service, engine = _service(tmp_path, client)

    operation = await service.submit_respond(ID, "allow")
    done = await engine.wait_terminal(operation.id)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sbx.demo_no_record"


async def test_verify_fails_when_request_still_pending(tmp_path: Path) -> None:
    client = StubClient([_record()])
    original_respond = client.approval_respond

    def respond_without_effect(approval_id: str, option: str) -> str:
        # Команда отвечает успехом, но запрос из списка не уходит.
        client.calls.append(("respond", approval_id, option))
        return f"Response recorded: {option}."

    client.approval_respond = respond_without_effect  # type: ignore[method-assign]
    del original_respond
    service, engine = _service(tmp_path, client)

    operation = await service.submit_respond(ID, "allow")
    done = await engine.wait_terminal(operation.id)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "network.approval_respond_failed"
    assert done.steps[-1].id == "verify" and done.steps[-1].status is StepStatus.FAILED


async def test_respond_without_client_is_no_sbx(tmp_path: Path) -> None:
    service, engine = _service(tmp_path, None)
    with pytest.raises(CodeError) as excinfo:
        await service.submit_respond(ID, "allow")
    assert excinfo.value.body.code == "system.no_sbx"
    assert engine.list(limit=10) == []


async def test_respond_list_read_failure_is_unavailable(tmp_path: Path) -> None:
    client = StubClient([])

    def boom() -> list[ApprovalRecord]:
        raise SbxError("sbx.timeout", {"args": []}, "timed out")

    client.approval_list = boom  # type: ignore[method-assign]
    service, _ = _service(tmp_path, client)
    with pytest.raises(CodeError) as excinfo:
        await service.submit_respond(ID, "allow")
    assert excinfo.value.body.code == "network.approval_unavailable"
