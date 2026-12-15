"""Тесты API операций: список, карточка, журнал с позиции, отмена (T-1.4.4)."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import quote

import httpx
import pytest
from fastapi import FastAPI

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.ops import build_operation_router
from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import Operation, OperationStatus
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

TITLE = Localized(code="op.title.render", params={"image": "demo"})
PREFIX = "/api/v1"


@pytest.fixture
def engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=5.0,
    )


@pytest.fixture
async def client(engine: OperationEngine) -> AsyncIterator[httpx.AsyncClient]:
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(build_operation_router(engine, engine.logs), prefix=PREFIX)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://core") as async_client:
        yield async_client


async def test_list_operations_returns_items_newest_first(
    engine: OperationEngine, client: httpx.AsyncClient
) -> None:
    """Список операций, новые сверху; фильтр по статусу (FR-OPS-01)."""
    release = asyncio.Event()

    async def holder(ctx: OperationContext) -> None:
        await release.wait()

    async def quick(ctx: OperationContext) -> None:
        await ctx.log("done quickly")

    first = engine.submit(holder, type="image.validate", title=TITLE)
    second = engine.submit(quick, type="image.validate", title=TITLE)
    await engine.wait_terminal(second.id)
    third = engine.submit(holder, type="image.validate", title=TITLE)

    response = await client.get(f"{PREFIX}/operations", params={"limit": 10})
    assert response.status_code == 200
    items = response.json()["items"]
    assert [item["id"] for item in items[:3]] == [third.id, second.id, first.id]
    assert items[0]["title"] == {"code": "op.title.render", "params": {"image": "demo"}}
    assert items[1]["status"] == "succeeded"

    running = await client.get(f"{PREFIX}/operations", params={"status": "running"})
    assert {item["id"] for item in running.json()["items"]} == {first.id, third.id}

    release.set()
    await engine.wait_terminal(first.id)
    await engine.wait_terminal(third.id)


async def test_get_operation_card_and_404(
    engine: OperationEngine, client: httpx.AsyncClient
) -> None:
    """Карточка операции; неизвестный идентификатор — 404 operation.not_found."""

    async def quick(ctx: OperationContext) -> None:
        pass

    op = engine.submit(quick, type="image.render", title=TITLE)
    await engine.wait_terminal(op.id)

    response = await client.get(f"{PREFIX}/operations/{op.id}")
    assert response.status_code == 200
    card = response.json()
    assert card["id"] == op.id
    assert card["status"] == "succeeded"
    assert card["queueClass"] == "render"
    assert card["logLines"] == 0

    missing = await client.get(f"{PREFIX}/operations/op_absent")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "operation.not_found"
    assert missing.json()["error"]["params"] == {"id": "op_absent"}


async def test_operation_log_json_and_text(
    engine: OperationEngine, client: httpx.AsyncClient
) -> None:
    """Журнал с позиции: json — LogPage, text — сырой текст (FR-OPS-02)."""

    async def handler(ctx: OperationContext) -> None:
        for number in range(1, 6):
            await ctx.log(f"row {number}")

    op = engine.submit(handler, type="image.render", title=TITLE)
    await engine.wait_terminal(op.id)

    page = await client.get(f"{PREFIX}/operations/{op.id}/log", params={"from": 0, "limit": 2})
    assert page.status_code == 200
    body = page.json()
    assert [line["line"] for line in body["lines"]] == [1, 2]
    assert body["lines"][0]["text"] == "row 1"
    assert body["next"] == 3

    # `from` включительно: запрос с `next` продолжает без пропусков (10.9).
    rest = await client.get(f"{PREFIX}/operations/{op.id}/log", params={"from": 3})
    assert [line["text"] for line in rest.json()["lines"]] == ["row 3", "row 4", "row 5"]
    assert rest.json()["next"] == 0

    text = await client.get(
        f"{PREFIX}/operations/{op.id}/log", params={"format": "text", "limit": 2}
    )
    assert text.status_code == 200
    assert text.headers["content-type"].startswith("text/plain")
    assert "charset=utf-8" in text.headers["content-type"]
    assert text.text.count("\n") == 2
    assert "row 1" in text.text and "row 3" not in text.text

    missing = await client.get(f"{PREFIX}/operations/op_absent/log")
    assert missing.status_code == 404


async def test_log_and_list_limits_are_validated(
    engine: OperationEngine, client: httpx.AsyncClient
) -> None:
    """Границы страниц: гигантский limit и отрицательный from отвергаются, файл не втягивается."""

    async def handler(ctx: OperationContext) -> None:
        for number in range(1, 4):
            await ctx.log(f"row {number}")

    op = engine.submit(handler, type="image.render", title=TITLE)
    await engine.wait_terminal(op.id)

    huge = await client.get(f"{PREFIX}/operations/{op.id}/log", params={"limit": 10**9})
    assert huge.status_code == 400  # request.invalid через обработчик ошибок

    zero = await client.get(f"{PREFIX}/operations/{op.id}/log", params={"limit": 0})
    assert zero.status_code == 400

    negative_from = await client.get(f"{PREFIX}/operations/{op.id}/log", params={"from": -1})
    assert negative_from.status_code == 400

    huge_list = await client.get(f"{PREFIX}/operations", params={"limit": 10**9})
    assert huge_list.status_code == 400

    # Границы принимаются: страница и список работают.
    ok = await client.get(f"{PREFIX}/operations/{op.id}/log", params={"limit": 10_000})
    assert ok.status_code == 200
    ok_list = await client.get(f"{PREFIX}/operations", params={"limit": 1_000})
    assert ok_list.status_code == 200


async def test_malformed_operation_id_gives_404(
    engine: OperationEngine, client: httpx.AsyncClient
) -> None:
    """Кривой идентификатор — 404 operation.not_found, а не 500 internal.error.

    Идентификатор с разделителями не должен доходить до файловых операций:
    он мог бы прийти из истории с повреждённой строкой.
    """
    for bad in ["weird id", "../settings.json", "..", "a/b"]:
        response = await client.get(
            f"{PREFIX}/operations/{quote(bad)}/log", params={"format": "text"}
        )
        assert response.status_code == 404, bad
        # Тело ошибки зависит от уровня отсечки: наш обработчик даёт operation.not_found,
        # роутер для пути с разделителем — request.not_found (единый вид 404).
        body = response.json()
        if "error" in body:
            assert body["error"]["code"] in ("operation.not_found", "request.not_found"), bad

        card = await client.get(f"{PREFIX}/operations/{quote(bad)}")
        assert card.status_code == 404, bad


async def test_malformed_id_from_history_gives_404(
    engine: OperationEngine, client: httpx.AsyncClient
) -> None:
    """Операция с кривым id, пришедшая из повреждённой истории, не роняет маршрут журнала.

    До правки `logs.read` бросал ValueError на таком id — 500 internal.error.
    """
    now = datetime.now(UTC)
    engine._archived["weird id"] = Operation(
        id="weird id",
        type="image.render",
        status=OperationStatus.INTERRUPTED,
        title=TITLE,
        created_at=now,
        started_at=now,
        finished_at=now,
    )

    response = await client.get(f"{PREFIX}/operations/weird%20id/log")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "operation.not_found"


async def test_cancel_endpoint_states(engine: OperationEngine, client: httpx.AsyncClient) -> None:
    """Отмена: running → cancelling; завершённая — 409; неизвестная — 404 (FR-OPS-03)."""

    async def holder(ctx: OperationContext) -> None:
        while not ctx.cancel.is_set():
            await asyncio.sleep(0.01)

    async def quick(ctx: OperationContext) -> None:
        pass

    held = engine.submit(holder, type="image.render", title=TITLE)
    while held.status is not OperationStatus.RUNNING:
        await asyncio.sleep(0.01)

    response = await client.post(f"{PREFIX}/operations/{held.id}/cancel")
    assert response.status_code == 200
    assert response.json()["status"] == "cancelling"

    # Повторная отмена уже `cancelling` операции идемпотентна: не 409.
    repeat = await client.post(f"{PREFIX}/operations/{held.id}/cancel")
    assert repeat.status_code == 200
    assert repeat.json()["status"] == "cancelling"

    finished_held = await engine.wait_terminal(held.id)
    assert finished_held.status is OperationStatus.INTERRUPTED

    done = engine.submit(quick, type="image.render", title=TITLE)
    await engine.wait_terminal(done.id)
    finished = await client.post(f"{PREFIX}/operations/{done.id}/cancel")
    assert finished.status_code == 409
    assert finished.json()["error"]["code"] == "operation.not_cancellable"

    missing = await client.post(f"{PREFIX}/operations/op_absent/cancel")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "operation.not_found"
