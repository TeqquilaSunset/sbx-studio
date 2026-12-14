"""Правило строки состояния: этап без шага не дольше секунды (FR-GEN-02, NFR-PERF-03)."""

from __future__ import annotations

import asyncio
from datetime import timedelta

from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import Operation, StepStatus
from sbx_studio.shared.text import Localized

TITLE = Localized(code="op.title.render", params={"image": "demo"})
STATE_LINE_LIMIT = 1.0  # секунда — предел этапа без строки состояния


def _covered_gaps(op: Operation) -> list[timedelta]:
    """Промежутки без активного шага: старт → первый шаг, между шагами, последний шаг → конец."""
    gaps: list[timedelta] = []
    assert op.started_at is not None and op.finished_at is not None
    running = [s for s in op.steps if s.started_at is not None]
    assert running, "operation has no steps"
    first_started = running[0].started_at
    assert first_started is not None
    gaps.append(first_started - op.started_at)
    cursor = running[0].finished_at
    for step in running[1:]:
        assert cursor is not None and step.started_at is not None
        gaps.append(step.started_at - cursor)
        cursor = step.finished_at
    assert cursor is not None
    gaps.append(op.finished_at - cursor)
    return gaps


async def test_compliant_handler_has_no_stage_without_state_line(
    engine: OperationEngine,
) -> None:
    """Обработчик по правилу: шаг объявлен до этапа — пауз без строки состояния нет."""

    async def handler(ctx: OperationContext) -> None:
        ctx.step("fetch", Localized(code="op.step.fetch"))
        await asyncio.sleep(0.05)
        ctx.step("fetch", Localized(code="op.step.fetch"), StepStatus.SUCCEEDED)
        ctx.step("render", Localized(code="op.step.render"))
        await asyncio.sleep(0.05)
        ctx.step("render", Localized(code="op.step.render"), StepStatus.SUCCEEDED)

    op = engine.submit(handler, type="image.render", title=TITLE)
    result = await engine.wait_terminal(op.id)

    for gap in _covered_gaps(result):
        assert gap.total_seconds() < STATE_LINE_LIMIT


async def test_silent_handler_is_detectable_by_timeline(
    engine: OperationEngine,
) -> None:
    """Нарушение правила видно по шкале шагов: есть этап без активного шага > 1 с."""

    async def silent_handler(ctx: OperationContext) -> None:
        await asyncio.sleep(1.2)  # этап без шага — нарушение правила обработчиком
        ctx.step("late", Localized(code="op.step.late"))

    op = engine.submit(silent_handler, type="image.render", title=TITLE)
    result = await engine.wait_terminal(op.id, timeout=5)

    gaps = _covered_gaps(result)
    assert any(gap.total_seconds() > STATE_LINE_LIMIT for gap in gaps)
