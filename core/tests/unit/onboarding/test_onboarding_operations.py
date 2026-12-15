"""Операции мастера: политика deny-all и телеметрия через подменённый клиент."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.onboarding.service import OnboardingService, policy_mode_from_message
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import DiagnoseCheck, DiagnoseReport, DiagnoseSummary
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

TELEMETRY_RESTART_OUTPUT = (
    "Updated setting telemetry.disabled\n"
    "  Value:   true\n"
    "  Source:  override\n"
    "warning: this setting takes effect only after a daemon restart\n"
    "  try: sbx daemon restart\n"
)


def _report(status: str, message: str) -> DiagnoseReport:
    return DiagnoseReport(
        checks=[DiagnoseCheck(id="global-network-policy", status=status, message=message)],
        summary=DiagnoseSummary(),
    )


class _SetupStub:
    """Подменённый клиент: только команды онбординга, вызовы записываются."""

    def __init__(
        self,
        *,
        reports: Sequence[DiagnoseReport] = (),
        settings_output: str = "Updated setting telemetry.disabled\n  Value:   true\n",
    ) -> None:
        self._reports = list(reports)
        self._settings_output = settings_output
        self.calls: list[tuple[str, Any]] = []

    def diagnose(self, *, on_output: Any = None) -> DiagnoseReport:
        del on_output
        if len(self._reports) > 1:
            return self._reports.pop(0)
        return self._reports[0]

    def policy_init(self, mode: str, *, on_output: Any = None) -> str:
        del on_output
        self.calls.append(("policy_init", mode))
        return f"Initialized global network policy: {mode}"

    def policy_reset(self, *, force: bool = True, on_output: Any = None) -> str:
        del on_output
        self.calls.append(("policy_reset", force))
        return "Policy reset; daemon restarted"

    def settings_set(
        self, key: str, value: str | bool | int | float, *, on_output: Any = None
    ) -> str:
        del on_output
        self.calls.append(("settings_set", (key, value)))
        return self._settings_output


def _service(tmp_path: Path, client: _SetupStub) -> tuple[OnboardingService, OperationEngine]:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    health = HealthService(
        HealthDeps(
            library=library,
            data_dir=tmp_path,
            client=cast(SbxApi, client),
            disk_usage=lambda _p: (1, 0, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )
    service = OnboardingService(
        settings=settings,
        health=health,
        library=library,
        client=cast(SbxApi, client),
        engine=engine,
    )
    return service, engine


def test_policy_mode_parser() -> None:
    assert policy_mode_from_message("initialized (deny-all)") == "deny-all"
    assert policy_mode_from_message("initialized (balanced)") == "balanced"
    assert policy_mode_from_message("not initialized") == "not_initialized"
    assert policy_mode_from_message("policy is not configured") == "not_initialized"


async def test_policy_apply_already_deny_all_logs_and_succeeds(tmp_path: Path) -> None:
    client = _SetupStub(reports=[_report("pass", "initialized (deny-all)")])
    service, engine = _service(tmp_path, client)
    op = await service.submit_policy_apply()
    final = await engine.wait_terminal(op.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert final.type == "policy.apply"
    assert final.queue_class == "policy"
    assert client.calls == []
    assert [step.id for step in final.steps] == ["check"]
    log = engine.logs.read_text(op.id)
    assert "already deny-all" in log


async def test_policy_apply_initializes_when_not_initialized(tmp_path: Path) -> None:
    client = _SetupStub(
        reports=[
            _report("fail", "not initialized"),
            _report("pass", "initialized (deny-all)"),
        ]
    )
    service, engine = _service(tmp_path, client)
    op = await service.submit_policy_apply()
    final = await engine.wait_terminal(op.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert client.calls == [("policy_init", "deny-all")]
    assert [step.id for step in final.steps] == ["check", "init", "verify"]
    assert "policy init deny-all" in engine.logs.read_text(op.id)


async def test_policy_apply_resets_then_initializes_other_mode(tmp_path: Path) -> None:
    client = _SetupStub(
        reports=[
            _report("pass", "initialized (balanced)"),
            _report("pass", "initialized (deny-all)"),
        ]
    )
    service, engine = _service(tmp_path, client)
    op = await service.submit_policy_apply()
    final = await engine.wait_terminal(op.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert client.calls == [("policy_reset", True), ("policy_init", "deny-all")]
    assert [step.id for step in final.steps] == ["check", "reset", "init", "verify"]
    log = engine.logs.read_text(op.id)
    assert "policy reset --force" in log


async def test_policy_apply_fails_when_policy_not_applied(tmp_path: Path) -> None:
    client = _SetupStub(
        reports=[
            _report("pass", "initialized (balanced)"),
            _report("pass", "initialized (balanced)"),
        ]
    )
    service, engine = _service(tmp_path, client)
    op = await service.submit_policy_apply()
    final = await engine.wait_terminal(op.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "onboarding.policy_not_applied"
    failed = [step for step in final.steps if step.status.value == "failed"]
    assert failed and failed[0].id == "verify"


async def test_telemetry_disable_succeeds_without_restart(tmp_path: Path) -> None:
    client = _SetupStub(
        reports=[_report("pass", "initialized (deny-all)")],
        settings_output="Updated setting telemetry.disabled\n  Value:   true\n",
    )
    service, engine = _service(tmp_path, client)
    op = await service.submit_telemetry_disable()
    final = await engine.wait_terminal(op.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert final.type == "settings.apply"
    assert final.queue_class == "settings"
    assert client.calls == [("settings_set", ("telemetry.disabled", True))]
    assert [step.id for step in final.steps] == ["set"]
    assert final.steps[0].detail == {"key": "telemetry.disabled", "requiresRestart": False}


async def test_telemetry_disable_notes_daemon_restart(tmp_path: Path) -> None:
    client = _SetupStub(settings_output=TELEMETRY_RESTART_OUTPUT)
    service, engine = _service(tmp_path, client)
    op = await service.submit_telemetry_disable()
    final = await engine.wait_terminal(op.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == ["set", "restart"]
    restart = next(step for step in final.steps if step.id == "restart")
    assert restart.status.value == "skipped"
    assert restart.detail == {"requiresRestart": True}
    log = engine.logs.read_text(op.id)
    assert "daemon restart required" in log
    assert "sbx daemon restart" in log


async def test_settings_apply_rejects_key_outside_allow_list(tmp_path: Path) -> None:
    client = _SetupStub()
    service, _engine = _service(tmp_path, client)
    with pytest.raises(CodeError) as caught:
        await service.submit_settings_apply("browser.enabled", True)
    assert caught.value.body.code == "settings.key_not_allowed"
    assert client.calls == []
