"""Тесты устойчивости двигателя: сбой финализации, проглоченная отмена, предел памяти.

Каждый тест воспроизводит дефект из ревью и падал на коде до исправлений:
сбой диска или истории оставлял операцию `running` навсегда и занимал слот очереди.
"""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import MAX_TERMINAL_OPERATIONS, OperationContext, OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs, OperationLogWriter
from sbx_studio.ops.models import ACTIVE_STATUSES, Operation, OperationStatus
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

TITLE = Localized(code="op.title.render", params={"image": "demo"})
MARKER = "sbx-review-secret-2468"


async def _wait_for(condition: Callable[[], bool], timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        if time.monotonic() > deadline:
            raise AssertionError("condition not reached in time")
        await asyncio.sleep(0.01)


def _make_engine(tmp_path: Path, **kwargs: object) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=0.2,
        **kwargs,  # type: ignore[arg-type]
    )


async def test_slot_freed_when_log_writer_close_fails(tmp_path: Path) -> None:
    """Сбой диска при закрытии журнала не застивает слот: вторая операция класса стартует.

    До правки задача обработчика умирала на `writer.close()` — операция навсегда `running`,
    слот `render` занят, следующая операция класса вечно `queued`.
    """
    engine = _make_engine(tmp_path)
    logs = engine.logs
    original_open = logs.open_writer

    def broken_open(op_id: str, **kwargs: int) -> OperationLogWriter:
        writer = original_open(op_id, **kwargs)
        writer._flusher = None  # тестовый писатель без фонового сброса

        async def failing_close() -> None:
            raise OSError("disk full")

        writer.close = failing_close  # type: ignore[method-assign]
        return writer

    logs.open_writer = broken_open  # type: ignore[method-assign]

    async def quick(ctx: OperationContext) -> None:
        await ctx.log("one line")

    op1 = engine.submit(quick, type="image.render", title=TITLE)
    finished = await engine.wait_terminal(op1.id)
    assert finished.status is OperationStatus.SUCCEEDED  # сбой журнала не меняет исход
    assert engine._slots == {}  # слот свободен

    op2 = engine.submit(quick, type="image.render", title=TITLE)
    assert op2.status is OperationStatus.RUNNING  # очередь класса не заблокирована
    await engine.wait_terminal(op2.id)


async def test_slot_freed_when_history_append_fails(tmp_path: Path) -> None:
    """Сбой постановки записи истории не оставляет операцию активной и слот занятым."""
    engine = _make_engine(tmp_path)
    history = engine.history

    def failing_enqueue(operation: object) -> None:
        raise OSError("history disk full")

    history.enqueue = failing_enqueue  # type: ignore[method-assign]

    async def quick(ctx: OperationContext) -> None:
        pass

    op1 = engine.submit(quick, type="image.render", title=TITLE)
    finished = await engine.wait_terminal(op1.id)
    assert finished.status is OperationStatus.SUCCEEDED
    assert engine._slots == {}

    op2 = engine.submit(quick, type="image.render", title=TITLE)
    assert op2.status is OperationStatus.RUNNING
    await engine.wait_terminal(op2.id)


async def test_error_hints_and_details_are_scrubbed(tmp_path: Path) -> None:
    """Секрет в hints, Issue.hint и Issue.params скрыт: тело ошибки чисто до событий и API."""
    engine = _make_engine(tmp_path)

    async def failing(ctx: OperationContext) -> None:
        ctx.secret(MARKER)
        raise CodeError(
            ErrorBody(
                code="store.unreachable",
                technical=f"connect {MARKER} failed",
                params={"store": MARKER},
                details=[
                    Issue(code="store.certificate", params={"fingerprint": MARKER}, hint=MARKER)
                ],
                hints=["retry", f"token {MARKER}"],
            )
        )

    subscription = engine.bus.subscribe()
    op = engine.submit(failing, type="store.check", title=TITLE)
    result = await engine.wait_terminal(op.id)

    assert result.status is OperationStatus.FAILED
    assert result.error is not None
    assert MARKER not in result.error.technical
    assert result.error.params == {"store": "***"}
    assert result.error.hints == ["retry", "token ***"]
    detail = result.error.details[0]
    assert detail.hint == "***"
    assert detail.params == {"fingerprint": "***"}

    # Событие op.updated с телом ошибки тоже без секрета.
    envelope = subscription.queue.get_nowait()
    texts = [envelope]
    while not subscription.queue.empty():
        texts.append(subscription.queue.get_nowait())
    subscription.close()
    assert all(MARKER not in item.model_dump_json(by_alias=True) for item in texts)


async def test_shared_secret_stays_masked_until_all_operations_end(tmp_path: Path) -> None:
    """Две операции с одним значением: маска живёт до конца последней (счётный forget)."""
    engine = _make_engine(tmp_path)
    release_first = asyncio.Event()
    release_second = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        ctx.secret(MARKER)
        await release_first.wait()

    async def writer(ctx: OperationContext) -> None:
        ctx.secret(MARKER)
        # Пишем строку строго после завершения первой операции: раньше маску снимала она.
        while True:
            finished = engine.get(finished_id)
            if finished is not None and finished.status in (
                OperationStatus.INTERRUPTED,
                OperationStatus.SUCCEEDED,
            ):
                break
            await asyncio.sleep(0.01)
        await ctx.log(f"using {MARKER} again")
        await release_second.wait()  # держим операцию активной для проверки маски

    op1 = engine.submit(holder, type="store.publish", title=TITLE, object="a")
    finished_id = op1.id
    op2 = engine.submit(writer, type="store.publish", title=TITLE, object="b")
    await _wait_for(lambda: op2.status is OperationStatus.RUNNING)
    # Обе операции успели зарегистрировать значение: иначе гонка с forget первой.
    await _wait_for(lambda: engine._secret_refs.get(MARKER, 0) == 2)

    release_first.set()
    first = await engine.wait_terminal(op1.id)
    assert first.status is OperationStatus.SUCCEEDED
    # Строка второй операции попала на диск при живой маске.
    await _wait_for(lambda: engine.logs.read(op2.id).lines != [])
    page = engine.logs.read(op2.id)
    assert MARKER not in page.lines[0].text
    assert "***" in page.lines[0].text
    # Первая операция сняла только свою регистрацию: маска ещё действует.
    assert engine.scrubber.contains_registered(MARKER) is True

    release_second.set()
    second = await engine.wait_terminal(op2.id)
    assert second.status is OperationStatus.SUCCEEDED
    # Последняя операция сняла маску совсем.
    assert engine.scrubber.contains_registered(MARKER) is False


async def test_cancelling_op_finishes_even_if_handler_ignores_cancel(tmp_path: Path) -> None:
    """Проглотивший CancelledError обработчик не держит операцию в `cancelling` вечно."""
    engine = _make_engine(tmp_path)
    stop_at = time.monotonic() + 1.5  # «сломанный» обработчик сам остановится позже

    async def oblivious(ctx: OperationContext) -> None:
        while time.monotonic() < stop_at:
            # Проглатывает каждую отмену и продолжает работу.
            with contextlib.suppress(asyncio.CancelledError):
                await asyncio.sleep(0.05)

    op = engine.submit(oblivious, type="image.render", title=TITLE)
    await _wait_for(lambda: op.status is OperationStatus.RUNNING)

    started = time.monotonic()
    assert engine.cancel(op.id) is not None
    finished = await engine.wait_terminal(op.id, timeout=5)
    elapsed = time.monotonic() - started

    assert finished.status is OperationStatus.INTERRUPTED
    assert elapsed < 5.0

    # Слот освобождён: следующая операция класса стартует, не дожидаясь «сломанной» задачи.
    async def quick(ctx: OperationContext) -> None:
        pass

    follower = engine.submit(quick, type="image.render", title=TITLE)
    assert follower.status is OperationStatus.RUNNING
    await engine.wait_terminal(follower.id)


async def test_repeated_cancel_of_cancelling_operation_is_idempotent(tmp_path: Path) -> None:
    """Повторная отмена уже `cancelling` операции не даёт 409-поведение: возвращает операцию."""
    engine = _make_engine(tmp_path)

    async def holder(ctx: OperationContext) -> None:
        while not ctx.cancel.is_set():
            await asyncio.sleep(0.01)

    op = engine.submit(holder, type="image.render", title=TITLE)
    await _wait_for(lambda: op.status is OperationStatus.RUNNING)

    first = engine.cancel(op.id)
    assert first is not None and first.status is OperationStatus.CANCELLING
    second = engine.cancel(op.id)
    assert second is not None  # не «not_cancellable»
    assert second.status is OperationStatus.CANCELLING
    await engine.wait_terminal(op.id)
    assert engine.cancel(op.id) is None  # терминальная — как и раньше нельзя


async def test_terminal_operations_are_pruned_to_limit(tmp_path: Path) -> None:
    """Память ограничена: терминальные операции вытесняются в архив за пределом лимита."""
    engine = _make_engine(tmp_path, max_terminal=3)

    async def quick(ctx: OperationContext) -> None:
        pass

    ops = [engine.submit(quick, type="image.validate", title=TITLE) for _ in range(8)]
    # Все операции терминальны ( вытесненные из памяти считаются завершёнными).
    await _wait_for(
        lambda: all(
            engine.get(op.id) is None or engine.get(op.id).status not in ACTIVE_STATUSES  # type: ignore[union-attr]
            for op in ops
        )
    )

    assert MAX_TERMINAL_OPERATIONS == 200  # константа по умолчанию задокументирована
    assert len(engine._ops) <= 3  # в памяти только последние
    assert len(engine._archived) <= 3
    # Свежие доступны: последние три в памяти, ещё три в архиве.
    assert engine.get(ops[-1].id) is not None
    assert engine.get(ops[-4].id) is not None
    # Самые старые вытеснены совсем (8 операций при лимите 3+3) — память не растёт без границ.
    assert engine.get(ops[0].id) is None
    assert engine.get(ops[1].id) is None
    listed = engine.list(limit=100)
    assert len(listed) == 6
    assert listed[0].id == ops[-1].id


async def test_prune_archived_by_cutoff(tmp_path: Path) -> None:
    """`prune_archived` выкидывает архив старше срока — вместе с очисткой истории."""
    engine = _make_engine(tmp_path, max_terminal=2)

    async def quick(ctx: OperationContext) -> None:
        pass

    now = datetime.now(UTC)
    stale = engine._archived  # архив наполняется через restore/prune
    stale["op_old"] = _archived_operation("op_old", finished=now - timedelta(days=40))
    stale["op_fresh"] = _archived_operation("op_fresh", finished=now - timedelta(days=1))

    purged = engine.prune_archived(now - timedelta(days=30))

    assert purged == 1
    assert engine.get("op_old") is None
    assert engine.get("op_fresh") is not None


def _archived_operation(op_id: str, *, finished: datetime) -> Operation:
    return Operation(
        id=op_id,
        type="image.validate",
        status=OperationStatus.SUCCEEDED,
        title=TITLE,
        created_at=finished - timedelta(minutes=1),
        started_at=finished - timedelta(minutes=1),
        finished_at=finished,
    )
