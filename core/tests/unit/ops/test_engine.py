"""Тесты двигателя операций: состояния, очередь с классами, отмена, секреты (T-1.4.1)."""

from __future__ import annotations

import asyncio
import contextlib
import threading
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.events.bus import EventBus, Subscription
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs, OperationLogWriter
from sbx_studio.ops.models import LogLevel, OperationStatus, StepStatus
from sbx_studio.pipeline.runtime import call_cli
from sbx_studio.platform.processes import (
    CommandScope,
    ProcessHandle,
    ProcessResult,
    ProcessRunner,
    command_scope,
    current_scope,
    register_in_scope,
)
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.models import KitValidateResult
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

RENDER_TITLE = Localized(code="op.title.render", params={"image": "demo"})
STORE_TITLE = Localized(code="op.title.store", params={"store": "a"})


async def _wait_for(
    condition: Callable[[], bool], timeout: float = 5.0, interval: float = 0.01
) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        if time.monotonic() > deadline:
            raise AssertionError("condition not reached in time")
        await asyncio.sleep(interval)


def _drain(bus: EventBus, subscription: Subscription) -> list[tuple[str, dict[str, object]]]:
    """Собирает события, накопившиеся в подписке, и закрывает её."""
    events: list[tuple[str, dict[str, object]]] = []
    while not subscription.queue.empty():
        envelope = subscription.queue.get_nowait()
        events.append((envelope.kind, dict(envelope.data)))
    subscription.close()
    return events


async def test_success_flow_with_steps_log_progress(engine: OperationEngine) -> None:
    """Обработчик объявляет шаги, пишет журнал и прогресс — операция «успешно» (FR-OPS-01)."""

    async def handler(ctx: OperationContext) -> None:
        ctx.step("validate", Localized(code="op.step.validate"))
        await ctx.log("validating image")
        ctx.progress(done=1, total=2, unit="steps")
        ctx.step("validate", Localized(code="op.step.validate"), StepStatus.SUCCEEDED)
        ctx.step("render", Localized(code="op.step.render"))
        await ctx.log("render done", level=LogLevel.DEBUG)
        ctx.step("render", Localized(code="op.step.render"), StepStatus.SUCCEEDED)

    op = engine.submit(handler, type="image.render", title=RENDER_TITLE)
    assert op.cancellable is True
    result = await engine.wait_terminal(op.id)

    assert result.status is OperationStatus.SUCCEEDED
    assert result.finished_at is not None
    assert result.started_at is not None
    assert [step.status for step in result.steps] == [
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
    ]
    assert result.steps[0].started_at is not None
    assert result.steps[0].finished_at is not None
    assert result.progress is not None and result.progress.done == 1
    assert result.log_lines == 2
    assert result.cancellable is False
    assert result.error is None
    page = engine.logs.read(op.id)
    assert [line.text for line in page.lines] == ["validating image", "render done"]
    assert page.next == 0


async def test_submit_keeps_params_in_operation_list_and_events(
    engine: OperationEngine, bus: EventBus
) -> None:
    """Параметры повтора сохраняются в операции и попадают в список и события (T-3.10.4)."""

    async def handler(ctx: OperationContext) -> None:
        pass

    subscription = bus.subscribe()
    op = engine.submit(
        handler,
        type="image.render",
        title=RENDER_TITLE,
        object="demo",
        params={"name": "demo"},
    )
    assert op.params == {"name": "demo"}
    await engine.wait_terminal(op.id)

    stored = engine.get(op.id)
    assert stored is not None and stored.params == {"name": "demo"}
    listed = engine.list(limit=10, status=OperationStatus.SUCCEEDED)
    assert any(item.id == op.id and item.params == {"name": "demo"} for item in listed)
    updated = [
        cast(dict[str, Any], data["operation"])["params"]
        for kind, data in _drain(bus, subscription)
        if kind == "op.updated" and cast(dict[str, Any], data["operation"])["id"] == op.id
    ]
    assert updated and all(value == {"name": "demo"} for value in updated)


async def test_configure_max_terminal_moves_excess_to_archive(engine: OperationEngine) -> None:
    """configure_max_terminal сужает память сразу: лишние терминальные уходят в архив."""

    async def handler(ctx: OperationContext) -> None:
        pass

    operations = []
    for _ in range(6):
        op = engine.submit(handler, type="image.validate", title=RENDER_TITLE)
        await engine.wait_terminal(op.id)
        operations.append(op)

    engine.configure_max_terminal(2)

    # В памяти — две последние терминальные операции; самые старые вытеснены.
    live = [op_id for op_id in engine._order if op_id in engine._ops]
    assert live == [operations[-2].id, operations[-1].id]
    assert engine.get(operations[0].id) is None
    assert engine.get(operations[-1].id) is not None
    assert len(engine.list(limit=100)) <= 4


def _log_lines(event: dict[str, object]) -> list[dict[str, object]]:
    """Строки пакета события op.log: data.lines — массив строк журнала."""
    return cast(list[dict[str, object]], event["lines"])


async def test_log_events_carry_line_numbers_and_multiline_splits(
    engine: OperationEngine, bus: EventBus
) -> None:
    """Строка журнала уходит в событие с номером; многострочный текст режется на строки."""

    async def handler(ctx: OperationContext) -> None:
        await ctx.log("first\nsecond")

    subscription = bus.subscribe()
    op = engine.submit(handler, type="image.render", title=RENDER_TITLE)
    await engine.wait_terminal(op.id)

    events = [data for kind, data in _drain(bus, subscription) if kind == "op.log"]
    assert all("line" not in event for event in events)  # поле data.line убрано
    lines = [line for event in events for line in _log_lines(event)]
    assert [line["text"] for line in lines] == ["first", "second"]
    assert [line["line"] for line in lines] == [1, 2]
    assert [line["level"] for line in lines] == ["info", "info"]
    assert all(line["stream"] == "stdout" for line in lines)


async def test_failure_with_code_error_keeps_body(engine: OperationEngine) -> None:
    """CodeError из обработчика даёт failed с тем же телом ошибки."""

    async def handler(ctx: OperationContext) -> None:
        ctx.step("work", Localized(code="op.step.work"))
        raise CodeError(ErrorBody(code="library.locked", technical="file is open", hints=["retry"]))

    op = engine.submit(handler, type="image.render", title=RENDER_TITLE)
    result = await engine.wait_terminal(op.id)

    assert result.status is OperationStatus.FAILED
    assert result.error is not None
    assert result.error.code == "library.locked"
    assert result.error.technical == "file is open"
    assert result.error.hints == ["retry"]
    # Незакрытый шаг проваливается вместе с операцией.
    assert result.steps[0].status is StepStatus.FAILED


async def test_generic_failure_hides_technical_text(engine: OperationEngine) -> None:
    """Обычное исключение даёт код op.failed; технический текст проходит фильтр сокрытия."""

    async def handler(ctx: OperationContext) -> None:
        ctx.secret("SUPERSECRET-42")
        raise ValueError("boom SUPERSECRET-42")

    op = engine.submit(handler, type="image.render", title=RENDER_TITLE)
    result = await engine.wait_terminal(op.id)

    assert result.status is OperationStatus.FAILED
    assert result.error is not None
    assert result.error.code == "op.failed"
    assert "SUPERSECRET-42" not in result.error.technical
    assert "ValueError" in result.error.technical


async def test_unknown_type_is_rejected(engine: OperationEngine) -> None:
    """Тип вне реестра отклоняется сразу, без операции."""

    async def handler(ctx: OperationContext) -> None:
        pass

    with pytest.raises(CodeError) as error:
        engine.submit(handler, type="image.nonexistent", title=RENDER_TITLE)
    assert error.value.body.code == "operation.unknown_type"


async def test_second_same_class_waits_with_explanation(
    engine: OperationEngine,
) -> None:
    """Вторая операция того же класса стоит в очереди с шагом-пояснением (FR-OPS-06)."""
    release_first = asyncio.Event()
    first_done = asyncio.Event()

    async def first(ctx: OperationContext) -> None:
        ctx.step("work", Localized(code="op.step.work"))
        await release_first.wait()
        first_done.set()

    async def second(ctx: OperationContext) -> None:
        ctx.step("work", Localized(code="op.step.work"))

    op1 = engine.submit(first, type="image.render", title=RENDER_TITLE)
    op2 = engine.submit(second, type="image.render", title=RENDER_TITLE)

    assert op1.status is OperationStatus.RUNNING
    assert op2.status is OperationStatus.QUEUED
    note = op2.steps[-1]
    assert note.id == "queued"
    assert note.title.code == "op.step.queued"
    assert note.title.params == {"queueClass": "render", "ahead": 1}

    release_first.set()
    final1 = await engine.wait_terminal(op1.id)
    final2 = await engine.wait_terminal(op2.id)
    assert final1.status is OperationStatus.SUCCEEDED
    assert final2.status is OperationStatus.SUCCEEDED
    # Шаг-пояснение закрыт как пропущенный: он не выполнялся (проверка по id шага).
    note_step = next(step for step in final2.steps if step.id == "queued")
    assert note_step.status is StepStatus.SKIPPED
    assert note_step.finished_at is not None
    # Шаг работы, напротив, выполнен.
    work_step = next(step for step in final2.steps if step.id == "work")
    assert work_step.status is StepStatus.SUCCEEDED


async def test_keyed_classes_run_in_parallel_per_key(engine: OperationEngine) -> None:
    """store:a и store:b идут параллельно; вторая store:a ждёт (10.6.3)."""
    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        await release.wait()

    async def quick(ctx: OperationContext) -> None:
        pass

    op_store_a = engine.submit(holder, type="store.publish", title=STORE_TITLE, object="a")
    op_store_b = engine.submit(quick, type="store.publish", title=STORE_TITLE, object="b")
    op_store_a2 = engine.submit(quick, type="store.publish", title=STORE_TITLE, object="a")

    assert op_store_a.queue_class == "store:a"
    assert op_store_b.queue_class == "store:b"
    await _wait_for(lambda: op_store_b.status is OperationStatus.SUCCEEDED)
    assert op_store_a.status is OperationStatus.RUNNING
    assert op_store_a2.status is OperationStatus.QUEUED

    release.set()
    final_a2 = await engine.wait_terminal(op_store_a2.id)
    await engine.wait_terminal(op_store_a.id)
    assert final_a2.status is OperationStatus.SUCCEEDED


async def test_without_class_runs_unlimited(engine: OperationEngine) -> None:
    """Операции без класса параллельности не ограничены (10.6.3)."""
    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        await release.wait()

    op1 = engine.submit(holder, type="image.validate", title=RENDER_TITLE)
    op2 = engine.submit(holder, type="image.validate", title=RENDER_TITLE)
    await _wait_for(lambda: op1.status is OperationStatus.RUNNING)
    await _wait_for(lambda: op2.status is OperationStatus.RUNNING)
    release.set()
    await engine.wait_terminal(op1.id)
    await engine.wait_terminal(op2.id)


async def test_cancel_queued_marks_interrupted_immediately(
    engine: OperationEngine,
) -> None:
    """Отмена операции из очереди — сразу «прервано», первая продолжает работу."""
    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        await release.wait()

    async def quick(ctx: OperationContext) -> None:
        pass

    op1 = engine.submit(holder, type="image.render", title=RENDER_TITLE)
    op2 = engine.submit(quick, type="image.render", title=RENDER_TITLE)
    assert op2.status is OperationStatus.QUEUED

    result = engine.cancel(op2.id)
    assert result is not None and result.status is OperationStatus.INTERRUPTED
    assert result.error is not None and result.error.code == "op.cancelled"
    assert op1.status is OperationStatus.RUNNING

    release.set()
    final1 = await engine.wait_terminal(op1.id)
    assert final1.status is OperationStatus.SUCCEEDED


async def test_cancel_running_via_cancel_event(engine: OperationEngine) -> None:
    """Отмена ставит cancelling, взводит ctx.cancel; обработчик завершается — прервано (10.6.6)."""

    async def handler(ctx: OperationContext) -> None:
        ctx.step("wait", Localized(code="op.step.wait"))
        while not ctx.cancel.is_set():
            await asyncio.sleep(0.01)
        await ctx.log("cancelled cleanly")

    op = engine.submit(handler, type="image.render", title=RENDER_TITLE)
    await _wait_for(lambda: op.status is OperationStatus.RUNNING)

    result = engine.cancel(op.id)
    assert result is not None
    assert result.status is OperationStatus.CANCELLING
    assert result.cancellable is False

    finished = await engine.wait_terminal(op.id)
    assert finished.status is OperationStatus.INTERRUPTED
    assert finished.error is not None and finished.error.code == "op.cancelled"


async def test_cancel_ignoring_handler_is_cut_off_after_grace(
    tmp_path: Path, bus: EventBus
) -> None:
    """Обработчик, игнорирующий отмену, снимается по истечении срока (NFR-REL-01)."""
    from sbx_studio.ops.history import OperationHistory
    from sbx_studio.ops.logs import OperationLogs
    from sbx_studio.shared.scrubber import SecretScrubber

    grace = 0.2
    engine = OperationEngine(
        bus,
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=grace,
    )

    async def stubborn(ctx: OperationContext) -> None:
        ctx.step("sleep", Localized(code="op.step.sleep"))
        await asyncio.sleep(30)

    op = engine.submit(stubborn, type="image.render", title=RENDER_TITLE)
    await _wait_for(lambda: op.status is OperationStatus.RUNNING)

    started = time.monotonic()
    assert engine.cancel(op.id) is not None
    finished = await engine.wait_terminal(op.id, timeout=grace + 5)
    elapsed = time.monotonic() - started

    assert finished.status is OperationStatus.INTERRUPTED
    assert elapsed < 5.0  # отмена любой операции — не дольше 5 секунд


async def test_swallowing_handler_is_interrupted_within_cancel_budget(
    bus: EventBus, tmp_path: Path
) -> None:
    """Обработчик, глотающий CancelledError, снимается не позже cancel_grace + 0.5 с."""
    from sbx_studio.ops.history import OperationHistory
    from sbx_studio.ops.logs import OperationLogs
    from sbx_studio.shared.scrubber import SecretScrubber

    grace = 1.0
    engine = OperationEngine(
        bus,
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=grace,
    )
    release = asyncio.Event()
    tasks: list[asyncio.Task[None]] = []

    async def swallowing(ctx: OperationContext) -> None:
        ctx.step("sleep", Localized(code="op.step.sleep"))
        current = asyncio.current_task()
        if current is not None:
            tasks.append(current)
        while not release.is_set():
            try:
                await asyncio.sleep(0.05)
            except asyncio.CancelledError:
                continue

    op = engine.submit(swallowing, type="image.render", title=RENDER_TITLE)
    await _wait_for(lambda: op.status is OperationStatus.RUNNING)
    started = time.monotonic()
    assert engine.cancel(op.id) is not None
    while op.status is OperationStatus.CANCELLING:
        if time.monotonic() - started > grace + 5.0:
            break
        await asyncio.sleep(0.01)
    elapsed = time.monotonic() - started
    release.set()
    for task in tasks:
        with contextlib.suppress(asyncio.CancelledError):
            await task

    assert op.status is OperationStatus.INTERRUPTED
    assert elapsed <= grace + 0.5


async def test_handler_finishing_after_cancel_gives_interrupted(
    engine: OperationEngine,
) -> None:
    """Обработчик, завершившийся нормально после отмены, тоже даёт «прервано» (10.6.6)."""

    async def handler(ctx: OperationContext) -> None:
        await asyncio.sleep(0.05)
        if ctx.cancel.is_set():
            return  # завершился сам, но операция уже отменялась

    op = engine.submit(handler, type="image.render", title=RENDER_TITLE)
    await _wait_for(lambda: op.status is OperationStatus.RUNNING)
    engine.cancel(op.id)
    finished = await engine.wait_terminal(op.id)

    assert finished.status is OperationStatus.INTERRUPTED


async def test_cancel_terminal_or_unknown_or_not_cancellable(
    engine: OperationEngine,
) -> None:
    """Завершённую, неизвестную и неотменяемую операцию отменить нельзя (409 на API)."""

    async def quick(ctx: OperationContext) -> None:
        pass

    op = engine.submit(quick, type="image.render", title=RENDER_TITLE)
    await engine.wait_terminal(op.id)
    assert engine.cancel(op.id) is None
    assert engine.cancel("op_missing") is None

    locked = engine.submit(quick, type="image.validate", title=RENDER_TITLE, cancellable=False)
    await _wait_for(lambda: locked.status is OperationStatus.RUNNING)
    assert locked.cancellable is False
    assert engine.cancel(locked.id) is None
    await engine.wait_terminal(locked.id)


async def test_set_cancellable_controls_operation_cancellation(
    engine: OperationEngine, bus: EventBus
) -> None:
    """Точка невозврата: set_cancellable(False) запрещает отмену, True возвращает (10.6.6)."""
    lock = asyncio.Event()
    unlock = asyncio.Event()
    unlocked = asyncio.Event()
    finish = asyncio.Event()

    async def handler(ctx: OperationContext) -> None:
        ctx.step("work", Localized(code="op.step.work"))
        ctx.set_cancellable(False)
        lock.set()
        await unlock.wait()
        ctx.set_cancellable(True)
        unlocked.set()
        await finish.wait()

    subscription = bus.subscribe()
    op = engine.submit(handler, type="image.render", title=RENDER_TITLE)
    await lock.wait()

    assert op.cancellable is False
    assert engine.cancel(op.id) is None
    updates = [
        cast(dict[str, Any], data["operation"])
        for kind, data in _drain(bus, subscription)
        if kind == "op.updated" and cast(dict[str, Any], data["operation"])["id"] == op.id
    ]
    assert updates and updates[-1]["cancellable"] is False

    unlock.set()
    await unlocked.wait()
    assert op.cancellable is True
    result = engine.cancel(op.id)
    assert result is not None and result.status is OperationStatus.CANCELLING
    finish.set()
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.INTERRUPTED


async def test_secrets_hidden_during_operation_and_forgotten_after(
    engine: OperationEngine,
) -> None:
    """ctx.secret скрывает значение до записи и раздачи; в конце операции — forget (10.6.2)."""
    marker = "TOPSECRET-1234"
    scrubber = engine._scrubber
    seen_during_run: list[bool] = []

    async def handler(ctx: OperationContext) -> None:
        ctx.secret(marker)
        seen_during_run.append(scrubber.contains_registered(marker))
        await ctx.log(f"using {marker} now")

    op = engine.submit(handler, type="image.render", title=RENDER_TITLE)
    await engine.wait_terminal(op.id)

    assert seen_during_run == [True]
    assert scrubber.contains_registered(marker) is False
    page = engine.logs.read(op.id)
    assert page.lines and "***" in page.lines[0].text
    assert marker not in page.lines[0].text


async def test_list_is_newest_first_with_filter_and_limit(
    engine: OperationEngine,
) -> None:
    """Список — новые сверху; фильтр по статусу и предел (FR-OPS-01)."""
    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        await release.wait()

    async def quick(ctx: OperationContext) -> None:
        pass

    first = engine.submit(holder, type="image.validate", title=RENDER_TITLE)
    second = engine.submit(quick, type="image.validate", title=RENDER_TITLE)
    await engine.wait_terminal(second.id)
    third = engine.submit(holder, type="image.validate", title=RENDER_TITLE)

    all_ops = engine.list()
    assert [op.id for op in all_ops[:3]] == [third.id, second.id, first.id]

    running = engine.list(status=OperationStatus.RUNNING)
    assert {op.id for op in running} == {first.id, third.id}

    limited = engine.list(limit=1)
    assert [op.id for op in limited] == [third.id]

    release.set()
    for op in (first, third):
        await engine.wait_terminal(op.id)


async def test_log_write_failure_does_not_fail_operation(
    engine: OperationEngine, bus: EventBus, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Сбой диска при записи строки журнала не меняет исход операции (NFR-REL-01).

    До правки OSError выходил из `ctx.log`, обработчик падал — операция
    становилась failed из-за сбоя журнала, вопреки докстрингу (ревью P3).
    """

    async def broken_flush(self: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(OperationLogWriter, "flush", broken_flush)

    async def handler(ctx: OperationContext) -> None:
        await ctx.log("the only line")

    subscription = bus.subscribe()
    op = engine.submit(handler, type="image.render", title=RENDER_TITLE)
    result = await engine.wait_terminal(op.id)

    assert result.status is OperationStatus.SUCCEEDED
    assert result.error is None
    assert result.log_lines == 1  # строка учтена писателем
    events = [data for kind, data in _drain(bus, subscription) if kind == "op.log"]
    lines = [line for event in events for line in _log_lines(event)]
    assert [line["text"] for line in lines] == ["the only line"]  # событие ушло


async def test_log_events_are_batched_in_order(engine: OperationEngine, bus: EventBus) -> None:
    """100 строк уходят пакетами op.log.data.lines: событий заметно меньше, порядок сохранён."""
    total = 100

    async def handler(ctx: OperationContext) -> None:
        for index in range(total):
            await ctx.log(f"log line {index}")

    subscription = bus.subscribe()
    op = engine.submit(handler, type="image.render", title=RENDER_TITLE)
    await engine.wait_terminal(op.id)

    events = [data for kind, data in _drain(bus, subscription) if kind == "op.log"]
    assert 2 <= len(events) < total // 10
    assert all("line" not in event for event in events)
    assert all(isinstance(event["lines"], list) for event in events)
    lines = [line for event in events for line in _log_lines(event)]
    assert [line["line"] for line in lines] == list(range(1, total + 1))
    assert [line["text"] for line in lines] == [f"log line {index}" for index in range(total)]


async def test_log_batch_tail_sent_before_terminal_status(
    engine: OperationEngine, bus: EventBus
) -> None:
    """Остаток пакета уходит до op.updated с терминальным статусом."""
    total = 7

    async def handler(ctx: OperationContext) -> None:
        for index in range(total):
            await ctx.log(f"tail {index}")

    subscription = bus.subscribe()
    op = engine.submit(handler, type="image.render", title=RENDER_TITLE)
    await engine.wait_terminal(op.id)

    events = _drain(bus, subscription)
    log_indexes = [index for index, (kind, _) in enumerate(events) if kind == "op.log"]
    terminal_indexes = [
        index
        for index, (kind, data) in enumerate(events)
        if kind == "op.updated" and cast(dict[str, Any], data["operation"])["status"] == "succeeded"
    ]
    assert terminal_indexes
    assert log_indexes and log_indexes[-1] < terminal_indexes[-1]
    lines = [line for kind, data in events if kind == "op.log" for line in _log_lines(data)]
    assert [line["text"] for line in lines] == [f"tail {index}" for index in range(total)]


async def test_log_batch_flushes_by_timer_while_operation_runs(
    engine: OperationEngine, bus: EventBus
) -> None:
    """Через 50 мс после первой строки пакет уходит, не дожидаясь завершения операции."""
    release = asyncio.Event()

    async def handler(ctx: OperationContext) -> None:
        await ctx.log("early line")
        await release.wait()

    subscription = bus.subscribe(topics={"op.log"})
    op = engine.submit(handler, type="image.render", title=RENDER_TITLE)
    deadline = time.monotonic() + 3.0
    while subscription.queue.empty():
        if time.monotonic() > deadline:
            raise AssertionError("op.log batch was not flushed by timer")
        await asyncio.sleep(0.01)
    envelope = subscription.queue.get_nowait()
    assert envelope.kind == "op.log"
    assert [line["text"] for line in _log_lines(dict(envelope.data))] == ["early line"]
    assert op.status is OperationStatus.RUNNING
    release.set()
    await engine.wait_terminal(op.id)
    subscription.close()


async def test_cancel_all_without_running_loop_marks_interrupted(engine: OperationEngine) -> None:
    """cancel_all() вне живого цикла (остановка ядра) — операции «прервано», без исключений.

    До правки `cancel()` для running-операции звал `asyncio.get_running_loop()`
    и падал с RuntimeError: статус уже switching в cancelling, watcher не
    создавался, цикл отмены обрывался — остальные операции не отменялись
    (ревью P2).
    """
    started = asyncio.Event()
    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        started.set()
        await release.wait()

    async def queued(ctx: OperationContext) -> None:
        pass

    running = engine.submit(holder, type="image.render", title=RENDER_TITLE)
    await started.wait()
    # Тот же класс очереди: операция остаётся в очереди, пока держится первая.
    queued_op = engine.submit(queued, type="image.render", title=RENDER_TITLE)

    # Как в app.lifecycle._shutdown: цикл не запущен (worker-поток без цикла).
    await asyncio.to_thread(engine.cancel_all)

    assert running.status is OperationStatus.INTERRUPTED
    assert running.error is not None and running.error.code == "op.cancelled"
    assert queued_op.status is OperationStatus.INTERRUPTED

    # Хвост: обработчик дорабатывает, финализация идемпотентна.
    release.set()
    final = await engine.wait_terminal(running.id)
    assert final.status is OperationStatus.INTERRUPTED


async def test_hard_restart_restores_running_operation_interrupted(tmp_path: Path) -> None:
    """M-6: ядро убито во время операции — после перезапуска операция «прервано».

    Запись истории появляется при подаче и обновляется при старте: движок,
    собранный на том же каталоге, восстанавливает операцию без финализации,
    журнал операции остаётся на месте (10.6.6).
    """
    bus = EventBus()
    engine = OperationEngine(
        bus, OperationLogs(tmp_path), OperationHistory(tmp_path), SecretScrubber()
    )
    started = asyncio.Event()
    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        started.set()
        await ctx.log("working line")
        await release.wait()

    op = engine.submit(holder, type="image.render", title=RENDER_TITLE)
    await started.wait()
    for _ in range(50):  # журнал доходит до диска, пока операция running
        await asyncio.sleep(0.01)
        if (tmp_path / "logs" / "operations" / f"{op.id}.log").exists():
            break

    # «Крах»: финализации не было. Дожидаемся записи очереди истории и читаем
    # историю с диска как новый движок.
    await asyncio.to_thread(engine.history.flush)
    records = OperationHistory(tmp_path).read_all()
    assert [record.id for record in records] == [op.id]
    assert records[0].status is OperationStatus.RUNNING

    restarted = OperationEngine(
        EventBus(), OperationLogs(tmp_path), OperationHistory(tmp_path), SecretScrubber()
    )
    restarted.restore()
    restored = restarted.get(op.id)
    assert restored is not None
    assert restored.status is OperationStatus.INTERRUPTED
    assert restored.error is not None and restored.error.code == "op.restarted"
    assert (tmp_path / "logs" / "operations" / f"{op.id}.log").exists()

    # Хвост: если операция всё же доведена до конца, её терминальная запись
    # становится последней по идентификатору — чтение «последняя запись верна».
    release.set()
    await engine.wait_terminal(op.id)
    final = OperationHistory(tmp_path).read_all()
    by_id = {record.id: record for record in final}
    assert by_id[op.id].status is OperationStatus.SUCCEEDED


class _FakeHandle:
    """Процесс-заглушка: ждёт отмены или явного завершения."""

    def __init__(self, command: str) -> None:
        self.command = command
        self.cancel_calls = 0
        self._cancelled = threading.Event()
        self._done = threading.Event()
        self._finished = False

    @property
    def finished(self) -> bool:
        return self._finished

    def cancel(self) -> None:
        self.cancel_calls += 1
        self._cancelled.set()
        self._done.set()

    def finish(self) -> None:
        self._done.set()

    def wait(self, timeout: float | None = None) -> ProcessResult:
        del timeout
        if not self._done.wait(timeout=10.0):
            raise AssertionError(f"fake command {self.command} was not released")
        self._finished = True
        if self._cancelled.is_set():
            return ProcessResult(
                exit_code=None, stdout="", stderr="", duration_ms=1, cancelled=True
            )
        return ProcessResult(exit_code=0, stdout="ok", stderr="", duration_ms=1)


class _ScopedRunner:
    """Подделка ProcessRunner: регистрирует процессы в текущей области команд."""

    def __init__(self) -> None:
        self._handles: dict[str, _FakeHandle] = {}
        self._lock = threading.Lock()

    def start(self, args: Sequence[str], **kwargs: Any) -> _FakeHandle:
        del kwargs
        command = "kit" if "kit" in args else "version"
        handle = _FakeHandle(command)
        register_in_scope(cast(ProcessHandle, handle))
        with self._lock:
            self._handles[command] = handle
        return handle

    def handle(self, command: str) -> _FakeHandle | None:
        with self._lock:
            return self._handles.get(command)


async def test_cancel_operation_stops_only_its_own_command(tmp_path: Path) -> None:
    """Отмена операции A не задевает команду идущей параллельно операции B (10.6.6)."""
    runner = _ScopedRunner()
    client = SbxClient(runner=cast(ProcessRunner, runner), executable="sbx")
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=0.5,
    )
    outcomes: list[KitValidateResult] = []

    async def handler_a(ctx: OperationContext) -> None:
        ctx.step("work", Localized(code="op.step.work"))
        await call_cli(ctx, client, client.version)

    async def handler_b(ctx: OperationContext) -> None:
        ctx.step("work", Localized(code="op.step.work"))
        outcomes.append(await call_cli(ctx, client, client.kit_validate, "./kit"))

    op_a = engine.submit(handler_a, type="image.validate", title=RENDER_TITLE)
    op_b = engine.submit(handler_b, type="image.validate", title=RENDER_TITLE)
    await _wait_for(
        lambda: runner.handle("version") is not None and runner.handle("kit") is not None
    )

    assert engine.cancel(op_a.id) is not None
    done_a = await engine.wait_terminal(op_a.id, timeout=5.0)
    handle_a = runner.handle("version")
    handle_b = runner.handle("kit")
    assert handle_a is not None and handle_b is not None
    assert done_a.status is OperationStatus.INTERRUPTED
    assert handle_a.cancel_calls >= 1
    assert handle_b.cancel_calls == 0

    handle_b.finish()
    done_b = await engine.wait_terminal(op_b.id, timeout=5.0)
    assert done_b.status is OperationStatus.SUCCEEDED
    assert len(outcomes) == 1
    assert outcomes[0].cancelled is False
    assert outcomes[0].passed is True


async def test_operation_command_scope_does_not_leak_to_caller(tmp_path: Path) -> None:
    """Область команд операции живёт только в её задаче; у вызывающей стороны — прежняя."""
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=0.5,
    )
    seen: list[CommandScope | None] = []

    async def handler(ctx: OperationContext) -> None:
        seen.append(current_scope())

    assert current_scope() is None
    op = engine.submit(handler, type="image.validate", title=RENDER_TITLE)
    await engine.wait_terminal(op.id)
    assert seen and seen[0] is not None
    assert current_scope() is None

    with command_scope() as outer:
        second = engine.submit(handler, type="image.validate", title=RENDER_TITLE)
        await engine.wait_terminal(second.id)
        assert current_scope() is outer
    assert len(seen) == 2
    assert seen[1] is not None and seen[1] is not outer


async def test_same_exclusive_serializes_and_starts_after_first_finalization(
    engine: OperationEngine,
) -> None:
    """Операции с одним ключом исключения не идут одновременно (T-3.13.25)."""
    started = asyncio.Event()
    release = asyncio.Event()
    order: list[str] = []

    async def first(ctx: OperationContext) -> None:
        del ctx
        order.append("first-start")
        started.set()
        await release.wait()
        order.append("first-end")

    async def second(ctx: OperationContext) -> None:
        del ctx
        order.append("second")

    op1 = engine.submit(first, type="image.validate", title=RENDER_TITLE, exclusive="image:demo")
    op2 = engine.submit(second, type="image.validate", title=RENDER_TITLE, exclusive="image:demo")

    await started.wait()
    assert op1.status is OperationStatus.RUNNING
    assert op2.status is OperationStatus.QUEUED
    release.set()
    assert (await engine.wait_terminal(op1.id)).status is OperationStatus.SUCCEEDED
    assert (await engine.wait_terminal(op2.id)).status is OperationStatus.SUCCEEDED
    assert order == ["first-start", "first-end", "second"]


async def test_different_exclusive_keys_run_in_parallel(engine: OperationEngine) -> None:
    """Разные ключи исключения не мешают друг другу (T-3.13.25)."""
    started = asyncio.Event()
    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        del ctx
        started.set()
        await release.wait()

    async def quick(ctx: OperationContext) -> None:
        del ctx

    first = engine.submit(holder, type="image.validate", title=RENDER_TITLE, exclusive="image:a")
    await started.wait()
    second = engine.submit(quick, type="image.validate", title=RENDER_TITLE, exclusive="image:b")

    assert second.status is OperationStatus.RUNNING
    assert (await engine.wait_terminal(second.id)).status is OperationStatus.SUCCEEDED
    assert first.status is OperationStatus.RUNNING
    release.set()
    assert (await engine.wait_terminal(first.id)).status is OperationStatus.SUCCEEDED


async def test_without_exclusive_runs_while_exclusive_is_held(engine: OperationEngine) -> None:
    """Операция без ключа исключения не участвует в блокировке (T-3.13.25)."""
    started = asyncio.Event()
    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        del ctx
        started.set()
        await release.wait()

    async def quick(ctx: OperationContext) -> None:
        del ctx

    holder_op = engine.submit(
        holder, type="image.validate", title=RENDER_TITLE, exclusive="image:a"
    )
    await started.wait()
    plain = engine.submit(quick, type="image.validate", title=RENDER_TITLE)

    assert plain.status is OperationStatus.RUNNING
    assert (await engine.wait_terminal(plain.id)).status is OperationStatus.SUCCEEDED
    assert holder_op.status is OperationStatus.RUNNING
    release.set()
    assert (await engine.wait_terminal(holder_op.id)).status is OperationStatus.SUCCEEDED


async def test_exclusive_is_released_on_failure(engine: OperationEngine) -> None:
    """Ключ исключения освобождается и при неуспешном исходе (T-3.13.25)."""

    async def fail(ctx: OperationContext) -> None:
        del ctx
        raise CodeError(ErrorBody(code="op.failed", technical="boom"))

    async def quick(ctx: OperationContext) -> None:
        del ctx

    first = engine.submit(fail, type="image.validate", title=RENDER_TITLE, exclusive="image:demo")
    final = await engine.wait_terminal(first.id)
    assert final.status is OperationStatus.FAILED

    second = engine.submit(quick, type="image.validate", title=RENDER_TITLE, exclusive="image:demo")
    assert second.status is OperationStatus.RUNNING
    assert (await engine.wait_terminal(second.id)).status is OperationStatus.SUCCEEDED


async def test_exclusive_is_released_on_cancel_and_queued_cancel_keeps_lock(
    engine: OperationEngine,
) -> None:
    """Отмена держателя освобождает ключ; отмена стоящей в очереди ключ не трогает."""
    started = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        started.set()
        await ctx.cancel.wait()

    async def quick(ctx: OperationContext) -> None:
        del ctx

    first = engine.submit(holder, type="image.validate", title=RENDER_TITLE, exclusive="image:demo")
    await started.wait()
    queued = engine.submit(quick, type="image.validate", title=RENDER_TITLE, exclusive="image:demo")
    assert queued.status is OperationStatus.QUEUED

    engine.cancel(queued.id)
    queued_after = engine.get(queued.id)
    assert queued_after is not None and queued_after.status is OperationStatus.INTERRUPTED
    waiting = engine.submit(
        quick, type="image.validate", title=RENDER_TITLE, exclusive="image:demo"
    )
    assert waiting.status is OperationStatus.QUEUED

    engine.cancel(first.id)
    assert (await engine.wait_terminal(first.id)).status is OperationStatus.INTERRUPTED
    assert (await engine.wait_terminal(waiting.id)).status is OperationStatus.SUCCEEDED


async def test_exclusive_wait_explains_queue_ahead(engine: OperationEngine) -> None:
    """Ожидание занятого ключа исключения отражается в `ahead` пояснения очереди."""
    started = asyncio.Event()
    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        del ctx
        started.set()
        await release.wait()

    async def quick(ctx: OperationContext) -> None:
        del ctx

    render = engine.submit(holder, type="image.render", title=RENDER_TITLE, object="demo")
    await started.wait()
    build = engine.submit(quick, type="image.build", title=RENDER_TITLE, object="demo")

    assert render.status is OperationStatus.RUNNING
    assert build.status is OperationStatus.QUEUED
    note = next(step for step in build.steps if step.id == "queued")
    assert note.title.code == "op.step.queued"
    assert note.title.params["queueClass"] == "build"
    ahead = note.title.params["ahead"]
    assert isinstance(ahead, int) and ahead > 0

    release.set()
    assert (await engine.wait_terminal(render.id)).status is OperationStatus.SUCCEEDED
    assert (await engine.wait_terminal(build.id)).status is OperationStatus.SUCCEEDED
