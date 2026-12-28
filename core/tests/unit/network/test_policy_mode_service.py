"""Служба глобальной политики: смена режима и применение на подменённом клиенте.

Живые факты шага ``check``, пять шагов ``policy.init``, коды сетевых ошибок,
``policy.refresh``, демо-отказ ``sbx.demo_no_record`` (контракт пакета 3.2) и
400 на неизвестном режиме до подачи операции.
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Any, cast

import pytest

import sbx_studio.network.policy_mode as policy_mode_module
from sbx_studio.events.bus import EventBus
from sbx_studio.network.policy_mode import (
    DAEMON_NOT_READY_CODE,
    MODE_INVALID_CODE,
    MODE_STEPS,
    POLICY_INIT_FAILED_CODE,
    POLICY_REFRESH_FAILED_CODE,
    POLICY_RESET_FAILED_CODE,
    REFRESH_STEPS,
    GlobalPolicyService,
)
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import Operation, OperationStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import DaemonStatus
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import (
    DiagnoseCheck,
    DiagnoseReport,
    DiagnoseSummary,
    PolicyRule,
    PolicyRules,
    SandboxSummary,
    ServerVersion,
    VersionInfo,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"


def _report(status: str, message: str) -> DiagnoseReport:
    return DiagnoseReport(
        checks=[DiagnoseCheck(id="global-network-policy", status=status, message=message)],
        summary=DiagnoseSummary(),
    )


def _rules(editable: int, fixed: int = 0) -> PolicyRules:
    items = [
        PolicyRule(id=f"edit-{index}", editable=True, decision="allow") for index in range(editable)
    ]
    items += [
        PolicyRule(id=f"fixed-{index}", editable=False, decision="deny") for index in range(fixed)
    ]
    return PolicyRules(rules=items)


class _PolicyStub:
    """Подменённый клиент: чтения и команды политики, вызовы записываются."""

    def __init__(
        self,
        *,
        reports: Sequence[DiagnoseReport],
        rules: PolicyRules,
        sandboxes: Sequence[SandboxSummary],
        not_ready_probes: int = 0,
        reset_error: SbxError | None = None,
        init_error: SbxError | None = None,
        refresh_error: SbxError | None = None,
    ) -> None:
        self._reports = list(reports)
        self._rules = rules
        self._sandboxes = list(sandboxes)
        # Сколько первых проб готовности демона тот ещё не отвечает.
        self._not_ready_probes = not_ready_probes
        self._reset_error = reset_error
        self._init_error = init_error
        self._refresh_error = refresh_error
        self.calls: list[tuple[str, Any]] = []

    def policy_list(self, *, on_output: Any = None) -> PolicyRules:
        del on_output
        self.calls.append(("policy_list", None))
        return self._rules

    def list_sandboxes(self, *, on_output: Any = None) -> list[SandboxSummary]:
        del on_output
        self.calls.append(("list_sandboxes", None))
        return list(self._sandboxes)

    def diagnose(self, *, on_output: Any = None) -> DiagnoseReport:
        del on_output
        self.calls.append(("diagnose", None))
        if len(self._reports) > 1:
            return self._reports.pop(0)
        return self._reports[0]

    def daemon_status(self, *, on_output: Any = None) -> DaemonStatus:
        del on_output
        self.calls.append(("daemon_status", None))
        if self._not_ready_probes > 0:
            self._not_ready_probes -= 1
            return DaemonStatus(raw="Status: stopped", state="stopped")
        return DaemonStatus(raw="Status: running", state="running")

    def version(self, *, on_output: Any = None) -> VersionInfo:
        del on_output
        self.calls.append(("version", None))
        return VersionInfo(server=ServerVersion(state="running", version="v0.57.0"))

    def policy_reset(self, *, force: bool = True, on_output: Any = None) -> str:
        del on_output
        self.calls.append(("policy_reset", force))
        if self._reset_error is not None:
            raise self._reset_error
        return "Policy reset complete\n"

    def policy_init(self, mode: str, *, on_output: Any = None) -> str:
        del on_output
        self.calls.append(("policy_init", mode))
        if self._init_error is not None:
            raise self._init_error
        return f"Initialized global network policy: {mode}\n"

    def policy_refresh(self, *, on_output: Any = None) -> str:
        del on_output
        self.calls.append(("policy_refresh", None))
        if self._refresh_error is not None:
            raise self._refresh_error
        return "Governance policy refreshed\n"


def _running(name: str = "worker") -> SandboxSummary:
    return SandboxSummary(name=name, status="running")


def _stopped(name: str = "idle") -> SandboxSummary:
    return SandboxSummary(name=name, status="stopped")


def _service(tmp_path: Path, client: Any) -> tuple[GlobalPolicyService, OperationEngine]:
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )
    service = GlobalPolicyService(client=cast(SbxApi, client), engine=engine)
    return service, engine


async def _run(engine: OperationEngine, op_id: str) -> Operation:
    return await engine.wait_terminal(op_id)


async def test_submit_mode_runs_five_steps_with_live_facts(tmp_path: Path) -> None:
    # Служба читает режим один раз — при проверке после инициализации.
    client = _PolicyStub(
        reports=[_report("pass", "initialized (deny-all)")],
        rules=_rules(editable=2, fixed=1),
        sandboxes=[_running("worker"), _stopped("idle")],
    )
    service, engine = _service(tmp_path, client)
    op = service.submit_mode("deny-all")
    assert op.type == "policy.init"
    assert op.queue_class == "policy"
    assert op.title.code == "op.policy.init"
    assert op.title.params == {"mode": "deny-all"}
    final = await _run(engine, op.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == list(MODE_STEPS)
    check = final.steps[0]
    assert check.detail == {"editableRules": 2, "runningSandboxes": 1}
    log = engine.logs.read_text(op.id)
    assert "the reset removes 2 local rule(s)" in log
    assert "the reset stops 1 running sandbox(es)" in log
    assert "running sbx policy reset --force" in log
    assert "running sbx policy init deny-all" in log
    assert "global network policy is deny-all" in log
    names = [name for name, _detail in client.calls]
    assert names[:2] == ["policy_list", "list_sandboxes"]
    assert ("policy_reset", True) in client.calls
    assert ("policy_init", "deny-all") in client.calls


async def test_reset_failure_maps_to_network_code(tmp_path: Path) -> None:
    client = _PolicyStub(
        reports=[_report("pass", "initialized (deny-all)")],
        rules=_rules(editable=1),
        sandboxes=[],
        reset_error=SbxError(
            "sbx.command_failed",
            {"args": ["policy", "reset", "--force"], "exitCode": 1},
            "policy reset failed",
            exit_code=1,
        ),
    )
    service, engine = _service(tmp_path, client)
    op = service.submit_mode("balanced")
    final = await _run(engine, op.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == POLICY_RESET_FAILED_CODE
    assert final.error.params["exitCode"] == 1
    failed = [step for step in final.steps if step.status.value == "failed"]
    assert failed and failed[0].id == "reset"
    assert ("policy_init", "balanced") not in client.calls


async def test_daemon_not_ready_within_allotted_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(policy_mode_module, "DAEMON_WAIT_SLICE_SEC", 0.01)
    monkeypatch.setattr(policy_mode_module, "DAEMON_READY_TIMEOUT_S", 0.05)
    client = _PolicyStub(
        reports=[_report("pass", "initialized (deny-all)")],
        rules=_rules(editable=0),
        sandboxes=[],
        not_ready_probes=10**9,
    )
    service, engine = _service(tmp_path, client)
    op = service.submit_mode("deny-all")
    final = await _run(engine, op.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == DAEMON_NOT_READY_CODE
    # Секунды — целым числом вверх, не меньше единицы (как у операций демона).
    assert final.error.params["seconds"] == 1
    failed = [step for step in final.steps if step.status.value == "failed"]
    assert failed and failed[0].id == "wait"
    assert ("policy_init", "deny-all") not in client.calls


async def test_init_failure_maps_to_network_code(tmp_path: Path) -> None:
    client = _PolicyStub(
        reports=[_report("pass", "initialized (balanced)")],
        rules=_rules(editable=0),
        sandboxes=[],
        init_error=SbxError(
            "sbx.command_failed",
            {"args": ["policy", "init", "balanced"], "exitCode": 1},
            "policy init failed",
            exit_code=1,
        ),
    )
    service, engine = _service(tmp_path, client)
    op = service.submit_mode("balanced")
    final = await _run(engine, op.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == POLICY_INIT_FAILED_CODE
    assert final.error.params["exitCode"] == 1
    failed = [step for step in final.steps if step.status.value == "failed"]
    assert failed and failed[0].id == "init"


async def test_verify_mismatch_fails_with_mode_param(tmp_path: Path) -> None:
    # Проверка после инициализации показывает прежний режим — операция падает.
    client = _PolicyStub(
        reports=[_report("pass", "initialized (deny-all)")],
        rules=_rules(editable=0),
        sandboxes=[],
    )
    service, engine = _service(tmp_path, client)
    op = service.submit_mode("balanced")
    final = await _run(engine, op.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == POLICY_INIT_FAILED_CODE
    assert final.error.params["mode"] == "deny-all"
    failed = [step for step in final.steps if step.status.value == "failed"]
    assert failed and failed[0].id == "verify"
    assert failed[0].detail == {"mode": "deny-all"}


async def test_unknown_mode_is_rejected_before_submit(tmp_path: Path) -> None:
    client = _PolicyStub(reports=[], rules=_rules(editable=0), sandboxes=[])
    service, _engine = _service(tmp_path, client)
    with pytest.raises(CodeError) as caught:
        service.submit_mode("permissive")
    assert caught.value.body.code == MODE_INVALID_CODE
    assert caught.value.body.params == {"mode": "permissive"}
    assert client.calls == []


async def test_submit_requires_client(tmp_path: Path) -> None:
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )
    service = GlobalPolicyService(client=None, engine=engine)
    with pytest.raises(CodeError) as mode_error:
        service.submit_mode("deny-all")
    assert mode_error.value.body.code == "system.no_sbx"
    with pytest.raises(CodeError) as refresh_error:
        service.submit_refresh()
    assert refresh_error.value.body.code == "system.no_sbx"


async def test_refresh_success_runs_command_and_verify(tmp_path: Path) -> None:
    client = _PolicyStub(
        reports=[],
        rules=_rules(editable=3),
        sandboxes=[],
    )
    service, engine = _service(tmp_path, client)
    op = service.submit_refresh()
    assert op.type == "policy.refresh"
    assert op.queue_class == "policy"
    assert op.title.code == "op.policy.refresh"
    final = await _run(engine, op.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == list(REFRESH_STEPS)
    log = engine.logs.read_text(op.id)
    assert "running sbx policy refresh" in log
    assert "Governance policy refreshed" in log
    assert "policy ls answers: 3 rule(s)" in log
    names = [name for name, _detail in client.calls]
    assert names == ["policy_refresh", "policy_list"]


async def test_refresh_command_failure_maps_to_network_code(tmp_path: Path) -> None:
    client = _PolicyStub(
        reports=[],
        rules=_rules(editable=0),
        sandboxes=[],
        refresh_error=SbxError(
            "sbx.command_failed",
            {"args": ["policy", "refresh"], "exitCode": 1},
            "policy refresh failed",
            exit_code=1,
        ),
    )
    service, engine = _service(tmp_path, client)
    op = service.submit_refresh()
    final = await _run(engine, op.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == POLICY_REFRESH_FAILED_CODE
    assert final.error.params["exitCode"] == 1
    failed = [step for step in final.steps if step.status.value == "failed"]
    assert failed and failed[0].id == "command"


class _BlockingResetStub(_PolicyStub):
    """Сброс политики ждёт разрешения теста: отмена проверяется после его начала."""

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.reset_started = threading.Event()
        self.reset_release = threading.Event()

    def policy_reset(self, *, force: bool = True, on_output: Any = None) -> str:
        del on_output
        self.calls.append(("policy_reset", force))
        self.reset_started.set()
        self.reset_release.wait(timeout=5.0)
        return "Policy reset complete\n"


class _BlockingCheckStub(_PolicyStub):
    """Шаг ``check`` ждёт разрешения теста: отмена до сброса работает как прежде."""

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.check_started = threading.Event()
        self.check_release = threading.Event()

    def list_sandboxes(self, *, on_output: Any = None) -> list[SandboxSummary]:
        del on_output
        self.calls.append(("list_sandboxes", None))
        self.check_started.set()
        self.check_release.wait(timeout=5.0)
        return list(self._sandboxes)


async def test_cancel_after_reset_started_is_refused_and_init_runs(tmp_path: Path) -> None:
    """После начала сброса отмена невозможна: операция доходит до ``policy init`` (10.6.6)."""
    client = _BlockingResetStub(
        reports=[_report("pass", "initialized (deny-all)")],
        rules=_rules(editable=1),
        sandboxes=[],
    )
    service, engine = _service(tmp_path, client)
    op = service.submit_mode("deny-all")
    try:
        assert await asyncio.to_thread(client.reset_started.wait, 5.0)
        assert op.cancellable is False
        assert engine.cancel(op.id) is None
    finally:
        client.reset_release.set()
    final = await _run(engine, op.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert final.cancellable is False
    assert ("policy_reset", True) in client.calls
    assert ("policy_init", "deny-all") in client.calls
    log = engine.logs.read_text(op.id)
    assert "policy reset is irreversible for this operation: cancellation disabled" in log


async def test_cancel_during_check_stops_before_reset(tmp_path: Path) -> None:
    """Шаг ``check`` остаётся отменяемым: сброс и инициализация не запускаются."""
    client = _BlockingCheckStub(
        reports=[_report("pass", "initialized (deny-all)")],
        rules=_rules(editable=1),
        sandboxes=[],
    )
    service, engine = _service(tmp_path, client)
    op = service.submit_mode("deny-all")
    try:
        assert await asyncio.to_thread(client.check_started.wait, 5.0)
        assert engine.cancel(op.id) is not None
    finally:
        client.check_release.set()
    final = await _run(engine, op.id)

    assert final.status is OperationStatus.INTERRUPTED
    assert not any(name in ("policy_reset", "policy_init") for name, _ in client.calls)


async def test_demo_refuses_mode_change_and_refresh(tmp_path: Path) -> None:
    """Демо-режим: записей меняющих команд нет — честный отказ sbx.demo_no_record.

    Проверка живых фактов идёт по настоящим записям (`policy ls`, `ls`), сброс
    и применение отказывают: у подделки нет базовых записей этих команд.
    """
    client = FakeSbx(RecordStore(FIXTURES))
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "logs"),
        OperationHistory(tmp_path / "history"),
        SecretScrubber(),
    )
    service = GlobalPolicyService(client=cast(SbxApi, client), engine=engine)
    op = service.submit_mode("balanced")
    final = await engine.wait_terminal(op.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "sbx.demo_no_record"
    assert [step.id for step in final.steps] == ["check", "reset"]

    op_refresh = service.submit_refresh()
    final_refresh = await engine.wait_terminal(op_refresh.id)
    assert final_refresh.status is OperationStatus.FAILED
    assert final_refresh.error is not None
    assert final_refresh.error.code == "sbx.demo_no_record"
    assert [step.id for step in final_refresh.steps] == ["command"]
