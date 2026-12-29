"""Контракт списка операций: число нечитаемых записей истории (СИСТ-6, T-3.13.98)."""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.ops import build_operation_router
from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import Operation, OperationStatus
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

TITLE = Localized(code="op.title.render", params={"image": "demo"})
PREFIX = "/api/v1"


def _operation(op_id: str) -> Operation:
    now = utcnow()
    return Operation(
        id=op_id,
        type="image.render",
        status=OperationStatus.SUCCEEDED,
        title=TITLE,
        created_at=now,
        started_at=now,
        finished_at=now,
    )


@pytest.fixture
async def setup(
    tmp_path: Path,
) -> AsyncIterator[tuple[OperationEngine, httpx.AsyncClient]]:
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=5.0,
    )
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(build_operation_router(engine, engine.logs), prefix=PREFIX)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://core") as client:
        yield engine, client


async def test_list_operations_with_whole_history_has_zero_unreadable(
    setup: tuple[OperationEngine, httpx.AsyncClient],
) -> None:
    """Целая история: ответ содержит `unreadable: 0` и операции."""
    engine, client = setup
    engine.history.append(_operation("op_good"))
    engine.restore()

    response = await client.get(f"{PREFIX}/operations")

    assert response.status_code == 200
    body = response.json()
    assert body["unreadable"] == 0
    assert [item["id"] for item in body["items"]] == ["op_good"]


async def test_list_operations_with_broken_line_reports_unreadable(
    setup: tuple[OperationEngine, httpx.AsyncClient],
) -> None:
    """Битая строка в истории: ответ содержит `unreadable: 1` и целые записи."""
    engine, client = setup
    engine.history.append(_operation("op_good"))
    with engine.history.file.open("a", encoding="utf-8") as handle:
        handle.write("{broken\n")
    engine.restore()

    response = await client.get(f"{PREFIX}/operations")

    assert response.status_code == 200
    body = response.json()
    assert body["unreadable"] == 1
    assert [item["id"] for item in body["items"]] == ["op_good"]
