"""Операция удаления тома ``system.volume_remove``: шаги, журнал и ошибки (FR-GEN-01)."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.ops.types import OperationTypeRegistry, OperationTypeSpec
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxSummary, VolumeInfo
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.volumes.operations import VOLUME_REMOVE_TYPE
from sbx_studio.volumes.service import VolumeService


class StubClient:
    """Клиент-заглушка: тома и песочницы в памяти, вызовы записываются."""

    def __init__(
        self,
        volumes: list[VolumeInfo] | None = None,
        sandboxes: list[str] | None = None,
        *,
        keep_on_remove: bool = False,
    ) -> None:
        self.volumes = list(volumes or [])
        self.sandboxes = list(sandboxes or [])
        self.keep_on_remove = keep_on_remove
        self.list_calls: list[str | None] = []
        self.remove_calls: list[list[str]] = []

    def list_volumes(
        self, sandbox: str | None = None, *, on_output: Any = None
    ) -> list[VolumeInfo]:
        del on_output
        self.list_calls.append(sandbox)
        items = [item.model_copy(deep=True) for item in self.volumes]
        if sandbox:
            items = [item for item in items if item.sandbox_name == sandbox]
        return items

    def list_sandboxes(self, *, on_output: Any = None) -> list[SandboxSummary]:
        del on_output
        return [SandboxSummary(name=name, status="stopped") for name in self.sandboxes]

    def remove_volumes(self, names: Sequence[str], *, on_output: Any = None) -> None:
        del on_output
        self.remove_calls.append(list(names))
        if not self.keep_on_remove:
            self.volumes = [item for item in self.volumes if item.name not in names]

    def cancel_active(self) -> int:
        return 0


def make_engine(tmp_path: Path, *, with_type: bool = True) -> OperationEngine:
    types = OperationTypeRegistry()
    if with_type:
        types.register(
            OperationTypeSpec(name=VOLUME_REMOVE_TYPE, queue_prefix="volume", implemented=True)
        )
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        types=types,
    )


FREE = VolumeInfo(name="v2", sandbox_name="gone", path="/old/data", in_use=False)
IN_USE = VolumeInfo(
    name="v1", sandbox_name="dotnet10", path="/home/agent/.nuget", mounted=True, in_use=True
)


async def test_submit_remove_runs_check_remove_verify_and_logs(tmp_path: Path) -> None:
    client = StubClient([FREE], ["dotnet10"])
    engine = make_engine(tmp_path)
    service = VolumeService(cast(SbxApi, client), engine)

    op = service.submit_remove("v2")
    assert op.type == VOLUME_REMOVE_TYPE
    assert op.object == "v2"
    assert op.title.code == "op.volume.remove"
    assert op.title.params == {"name": "v2"}
    assert op.params == {"name": "v2"}

    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [(step.id, step.status) for step in done.steps] == [
        ("check", StepStatus.SUCCEEDED),
        ("remove", StepStatus.SUCCEEDED),
        ("verify", StepStatus.SUCCEEDED),
    ]
    assert client.remove_calls == [["v2"]]
    log = engine.logs.read_text(op.id)
    assert "volume v2 removed" in log
    assert "volume v2 absence verified" in log


async def test_submit_remove_fails_in_use_at_check_without_removing(tmp_path: Path) -> None:
    client = StubClient([IN_USE], ["dotnet10"])
    engine = make_engine(tmp_path)
    service = VolumeService(cast(SbxApi, client), engine)

    op = service.submit_remove("v1")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "volume.in_use"
    assert done.error.params == {"name": "v1", "sandbox": "dotnet10"}
    assert done.error.hints == ["volume.hint.remove_sandbox"]
    assert next((step.id, step.status) for step in done.steps) == ("check", StepStatus.FAILED)
    assert client.remove_calls == []


async def test_submit_remove_fails_not_found_at_check(tmp_path: Path) -> None:
    client = StubClient([FREE], ["dotnet10"])
    engine = make_engine(tmp_path)
    service = VolumeService(cast(SbxApi, client), engine)

    op = service.submit_remove("ghost")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "volume.not_found"
    assert done.error.params == {"name": "ghost"}
    assert client.remove_calls == []


async def test_submit_remove_fails_verify_when_volume_remains(tmp_path: Path) -> None:
    client = StubClient([FREE], ["dotnet10"], keep_on_remove=True)
    engine = make_engine(tmp_path)
    service = VolumeService(cast(SbxApi, client), engine)

    op = service.submit_remove("v2")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "volume.remove_failed"
    assert done.error.params == {"name": "v2"}
    steps = {step.id: step.status for step in done.steps}
    assert steps["check"] is StepStatus.SUCCEEDED
    assert steps["remove"] is StepStatus.SUCCEEDED
    assert steps["verify"] is StepStatus.FAILED


def test_submit_remove_without_registered_type_is_unknown_type(tmp_path: Path) -> None:
    """Пока тип не внесён в реестр оркестратором, подача отвечает operation.unknown_type."""
    client = StubClient([FREE], ["dotnet10"])
    engine = make_engine(tmp_path, with_type=False)
    service = VolumeService(cast(SbxApi, client), engine)

    with pytest.raises(CodeError) as caught:
        service.submit_remove("v2")

    assert caught.value.body.code == "operation.unknown_type"
    assert caught.value.body.params == {"type": VOLUME_REMOVE_TYPE}


def test_submit_remove_requires_client_and_engine(tmp_path: Path) -> None:
    engine = make_engine(tmp_path)
    with pytest.raises(CodeError) as no_client:
        VolumeService(None, engine).submit_remove("v2")
    assert no_client.value.body.code == "system.no_sbx"

    client = StubClient([FREE], ["dotnet10"])
    with pytest.raises(RuntimeError):
        VolumeService(cast(SbxApi, client)).submit_remove("v2")
