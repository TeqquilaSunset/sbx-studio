"""Очистка остановленных песочниц: предпросмотр и операция `sandbox.cleanup` (T-3.9.10)."""

from __future__ import annotations

from pathlib import Path
from typing import cast

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sandboxes.operations import SYSTEM_SANDBOX_AGENT, SYSTEM_SANDBOX_NAME
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxInfo, SandboxSummary
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore


class StubClient:
    """Клиент песочниц в памяти: состояния, вызовы и ошибки удаления."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.remove_errors: dict[str, Exception] = {}
        self.remove_calls: list[str] = []
        self.inspect_calls: list[str] = []

    def add(
        self,
        name: str,
        *,
        state: str = "stopped",
        agent: str = "shell",
        image: str = "image:1.0",
    ) -> None:
        self.infos[name] = SandboxInfo(
            id=f"id-{name}",
            name=name,
            agent=agent,
            state=state,
            image=image,
        )

    def list_sandboxes(self, *, on_output: object = None) -> list[SandboxSummary]:
        del on_output
        return [
            SandboxSummary(name=info.name, agent=info.agent, status=info.state)
            for info in self.infos.values()
        ]

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        self.inspect_calls.append(name)
        info = self.infos.get(name)
        if info is None:
            raise SbxError(
                "sbx.command_failed",
                {"args": ["inspect", name], "exitCode": 1},
                f"inspect {name} failed",
                raw=f"error: sandbox '{name}' not found\n",
                exit_code=1,
            )
        return info.model_copy(deep=True)

    def remove_sandbox(self, name: str, *, on_output: object = None) -> None:
        del on_output
        self.remove_calls.append(name)
        error = self.remove_errors.get(name)
        if error is not None:
            raise error
        self.infos.pop(name, None)


def make_engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "ops"),
        OperationHistory(tmp_path / "ops"),
        SecretScrubber(),
        cancel_grace=2.0,
    )


def make_service(
    tmp_path: Path, client: StubClient | None
) -> tuple[SandboxService, OperationEngine, StubClient | None]:
    engine = make_engine(tmp_path)
    settings = SettingsStore(tmp_path / "settings.json")
    service = SandboxService(
        cast(SbxApi, client) if client is not None else None,
        engine,
        settings,
    )
    return service, engine, client


def preview_service(tmp_path: Path, client: StubClient | None) -> SandboxService:
    engine = make_engine(tmp_path)
    return SandboxService(
        cast(SbxApi, client) if client is not None else None,
        engine,
        SettingsStore(tmp_path / "settings.json"),
    )


def test_cleanup_preview_lists_stopped_and_protects_system(tmp_path: Path) -> None:
    client = StubClient()
    client.add("stopped-one", state="stopped", image="img:1")
    client.add("running-one", state="running")
    client.add(SYSTEM_SANDBOX_NAME, state="stopped", agent=SYSTEM_SANDBOX_AGENT)
    service = preview_service(tmp_path, client)

    preview = service.cleanup_preview()

    assert [item.name for item in preview.items] == ["stopped-one", SYSTEM_SANDBOX_NAME]
    first = preview.items[0]
    assert first.agent == "shell" and first.status == "stopped"
    assert first.image == "img:1"
    assert first.system is False and first.removable is True and first.reason is None
    system = preview.items[1]
    assert system.system is True and system.removable is False
    assert system.reason is not None
    assert system.reason.code == "sandbox.system_protected"
    assert system.reason.params == {"name": SYSTEM_SANDBOX_NAME}


def test_cleanup_preview_without_client_is_no_sbx(tmp_path: Path) -> None:
    service = preview_service(tmp_path, None)
    with pytest.raises(CodeError) as caught:
        service.cleanup_preview()
    assert caught.value.body.code == "system.no_sbx"


async def test_cleanup_operation_removes_stopped_and_skips_running_and_system(
    tmp_path: Path,
) -> None:
    client = StubClient()
    client.add("stopped-one")
    client.add("stopped-two")
    client.add("running-one", state="running")
    client.add(SYSTEM_SANDBOX_NAME, state="stopped", agent=SYSTEM_SANDBOX_AGENT)
    service, engine, _ = make_service(tmp_path, client)

    operation = service.submit_cleanup(
        ["stopped-one", "running-one", SYSTEM_SANDBOX_NAME, "stopped-two"]
    )

    assert operation.type == "sandbox.cleanup"
    assert operation.title.code == "op.sandbox.cleanup"
    final = await engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert client.remove_calls == ["stopped-one", "stopped-two"]
    steps = {step.id: step for step in final.steps}
    assert steps["stopped-one:check"].status is StepStatus.SUCCEEDED
    assert steps["stopped-one:remove"].status is StepStatus.SUCCEEDED
    assert steps["stopped-one:verify"].status is StepStatus.SUCCEEDED
    assert steps["running-one:check"].status is StepStatus.SKIPPED
    assert steps["running-one:check"].detail == {"reason": "running"}
    assert steps[f"{SYSTEM_SANDBOX_NAME}:check"].status is StepStatus.SKIPPED
    assert steps[f"{SYSTEM_SANDBOX_NAME}:check"].detail == {"reason": "system"}
    assert final.progress is not None
    assert final.progress.done == 4 and final.progress.total == 4
    log = engine.logs.read_text(operation.id)
    assert "cleanup finished: removed=2, skipped=2, failed=0, total=4" in log
    assert f"sandbox {SYSTEM_SANDBOX_NAME} is a system sandbox; skipped" in log
    assert "sandbox running-one is running; skipped" in log


async def test_cleanup_failure_reports_counts(tmp_path: Path) -> None:
    client = StubClient()
    client.add("stopped-one")
    client.add("stopped-two")
    client.remove_errors["stopped-one"] = SbxError(
        "sbx.command_failed", {"exitCode": 1}, "remove failed"
    )
    service, engine, _ = make_service(tmp_path, client)

    operation = service.submit_cleanup(["stopped-one", "stopped-two"])
    final = await engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "sandbox.cleanup_failed"
    assert final.error.params == {"failed": 1, "total": 2}
    assert client.remove_calls == ["stopped-one", "stopped-two"]
    steps = {step.id: step for step in final.steps}
    assert steps["stopped-one:remove"].status is StepStatus.FAILED
    assert steps["stopped-two:remove"].status is StepStatus.SUCCEEDED
    assert final.progress is not None
    assert final.progress.done == 2 and final.progress.total == 2


async def test_cleanup_not_found_is_skipped(tmp_path: Path) -> None:
    client = StubClient()
    client.add("stopped-one")
    service, engine, _ = make_service(tmp_path, client)

    operation = service.submit_cleanup(["ghost", "stopped-one"])
    final = await engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    steps = {step.id: step for step in final.steps}
    assert steps["ghost:check"].status is StepStatus.SKIPPED
    assert steps["ghost:check"].detail == {"reason": "not_found"}
    assert client.remove_calls == ["stopped-one"]


def test_submit_cleanup_without_client(tmp_path: Path) -> None:
    service = preview_service(tmp_path, None)
    with pytest.raises(CodeError) as caught:
        service.submit_cleanup(["web"])
    assert caught.value.body.code == "system.no_sbx"
    assert service.client is None
