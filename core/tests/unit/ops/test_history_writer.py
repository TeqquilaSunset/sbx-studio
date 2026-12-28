"""Тесты очереди писателя истории: цикл событий не ждёт диск, порядок и восстановление.

Задача T-3.13.99 (сверка 2).
"""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import Operation, OperationStatus
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

TITLE = Localized(code="op.title.render", params={"image": "demo"})
WRITE_DELAY = 0.3


async def test_slow_history_write_does_not_block_event_loop(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Медленный диск истории не задерживает подачу и другие задачи цикла (10.6.6)."""
    original = OperationHistory._write_lines

    def slow_write(self: OperationHistory, lines: list[str]) -> None:
        time.sleep(WRITE_DELAY)
        original(self, lines)

    monkeypatch.setattr(OperationHistory, "_write_lines", slow_write)
    engine = OperationEngine(
        EventBus(), OperationLogs(tmp_path), OperationHistory(tmp_path), SecretScrubber()
    )

    async def handler(ctx: OperationContext) -> None:
        await ctx.log("one line")

    gaps: list[float] = []
    stop = asyncio.Event()

    async def ticker() -> None:
        last = time.monotonic()
        while not stop.is_set():
            await asyncio.sleep(0.01)
            now = time.monotonic()
            gaps.append(now - last)
            last = now

    ticker_task = asyncio.get_running_loop().create_task(ticker())
    started = time.monotonic()
    op = engine.submit(handler, type="image.render", title=TITLE)
    submit_elapsed = time.monotonic() - started
    # Подача только ставит запись в очередь: цикл не ждёт медленный диск.
    assert submit_elapsed < WRITE_DELAY / 2

    result = await engine.wait_terminal(op.id)
    stop.set()
    await ticker_task

    assert result.status is OperationStatus.SUCCEEDED
    # Пока шла запись истории, другие задачи цикла не стояли в ожидании диска.
    assert gaps and max(gaps) < WRITE_DELAY
    records = OperationHistory(tmp_path).read_all()
    assert [record.id for record in records] == [op.id]
    assert records[0].status is OperationStatus.SUCCEEDED
    raw = (tmp_path / "history" / "operations.jsonl").read_text(encoding="utf-8")
    statuses = [json.loads(line)["status"] for line in raw.splitlines()]
    assert statuses == ["queued", "running", "succeeded"]


def test_recover_flushes_queued_records_before_marking_interrupted(tmp_path: Path) -> None:
    """recover() сперва дописывает очередь, затем помечает активные операции прерванными."""
    history = OperationHistory(tmp_path)
    now = utcnow()
    operation = Operation(
        id="op_queued_write",
        type="image.render",
        status=OperationStatus.RUNNING,
        title=TITLE,
        created_at=now,
        started_at=now,
    )
    history.enqueue(operation)

    recovered = history.recover()

    assert [item.id for item in recovered] == ["op_queued_write"]
    assert recovered[0].status is OperationStatus.INTERRUPTED
    raw = (tmp_path / "history" / "operations.jsonl").read_text(encoding="utf-8")
    statuses = [json.loads(line)["status"] for line in raw.splitlines()]
    assert statuses == ["running", "interrupted"]
