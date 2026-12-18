"""Сборка части «Оповещения»: признак активных сборочных операций (T-3.6.13)."""

from __future__ import annotations

import datetime
from pathlib import Path
from typing import Any, cast

from sbx_studio.app.alerts_part import build_alerts_part
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import Operation, OperationStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxSummary
from sbx_studio.shared.text import Localized
from sbx_studio.store.settings import SettingsStore

NOW = datetime.datetime(2026, 12, 18, 12, 0, 0, tzinfo=datetime.UTC)


class _ClientStub:
    """Клиент ``sbx``: один список песочниц и пустой список шаблонов."""

    def __init__(self, sandboxes: list[SandboxSummary]) -> None:
        self._sandboxes = sandboxes

    def list_all_templates(self, *, on_output: Any = None) -> list[Any]:
        del on_output
        return []

    def list_sandboxes(self, *, on_output: Any = None) -> list[SandboxSummary]:
        del on_output
        return list(self._sandboxes)


class _EngineStub:
    """Движок операций: отдаёт заданные операции по статусу."""

    def __init__(self, operations: list[Operation]) -> None:
        self._operations = operations
        self.calls: list[tuple[int, OperationStatus | None]] = []

    def list(self, limit: int = 50, status: OperationStatus | None = None) -> list[Operation]:
        self.calls.append((limit, status))
        return [op for op in self._operations if status is None or op.status == status]


def _operation(op_type: str, status: OperationStatus = OperationStatus.RUNNING) -> Operation:
    return Operation(
        id="op-1",
        type=op_type,
        status=status,
        title=Localized(code="op.stub"),
        created_at=NOW,
    )


def _part(
    tmp_path: Path,
    *,
    operations: list[Operation] | None = None,
    busy: Any = None,
) -> Any:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    client = _ClientStub([SandboxSummary(name="sbxstudio-check-img-def456")])
    return build_alerts_part(
        data_dir=tmp_path,
        library=library,
        client=cast(SbxApi, client),
        divergence=lambda _image_id: (False, []),
        provider_views=lambda: [],
        engine=cast(OperationEngine, _EngineStub(operations or [])),
        busy=busy,
    )


def _has_build_alert(part: Any) -> bool:
    return any(alert.kind == "build_sandbox_left" for alert in part.service.alerts().items)


def test_active_check_operation_suppresses_leftover_alert(tmp_path: Path) -> None:
    part = _part(tmp_path, operations=[_operation("image.check")])
    assert not _has_build_alert(part)

    part = _part(tmp_path, operations=[_operation("image.build", OperationStatus.QUEUED)])
    assert not _has_build_alert(part)

    # Завершённая проверка и активная операция другого типа не подавляют остатки.
    part = _part(tmp_path, operations=[_operation("image.check", OperationStatus.SUCCEEDED)])
    assert _has_build_alert(part)

    part = _part(tmp_path, operations=[_operation("image.export")])
    assert _has_build_alert(part)


def test_explicit_busy_callback_overrides_engine_scan(tmp_path: Path) -> None:
    suppressed = _part(tmp_path, operations=[], busy=lambda: True)
    assert not _has_build_alert(suppressed)

    shown = _part(tmp_path, operations=[_operation("image.build")], busy=lambda: False)
    assert _has_build_alert(shown)
