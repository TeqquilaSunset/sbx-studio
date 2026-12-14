"""Общие фикстуры тестов операций."""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.shared.scrubber import SecretScrubber

CANCEL_GRACE_FOR_TESTS = 0.3


@pytest.fixture
def bus() -> EventBus:
    return EventBus()


@pytest.fixture
def engine(bus: EventBus, tmp_path: Path) -> OperationEngine:
    """Двигатель с коротким сроком отмены и журналом во временном каталоге."""
    return OperationEngine(
        bus,
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=CANCEL_GRACE_FOR_TESTS,
    )
