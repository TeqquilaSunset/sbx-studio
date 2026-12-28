"""Автотест сокрытия секретов: маркера нет в файлах, истории, событиях и API.

Требования: FR-SEC-03, NFR-OBS-03.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path
from typing import NamedTuple

import httpx
import pytest
from fastapi import FastAPI

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.ops import build_operation_router
from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

MARKER = "sbx-test-secret-token-987654321"
TITLE = Localized(code="op.title.store", params={"store": "a"})
PREFIX = "/api/v1"


class _Setup(NamedTuple):
    engine: OperationEngine
    bus: EventBus
    data_dir: Path


@pytest.fixture
def setup(tmp_path: Path) -> _Setup:
    bus = EventBus()
    engine = OperationEngine(
        bus,
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=5.0,
    )
    return _Setup(engine=engine, bus=bus, data_dir=tmp_path)


@pytest.fixture
async def client(setup: _Setup) -> AsyncIterator[httpx.AsyncClient]:
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(build_operation_router(setup.engine, setup.engine.logs), prefix=PREFIX)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://core") as async_client:
        yield async_client


async def run_marker_operation(setup: _Setup) -> list[str]:
    """Операция регистрирует маркер и рассыпает его по журналу, шагам и ошибке.

    Регистрация — в середине операции: строки до `ctx.secret` не содержат
    значения, ошибки в hints, Issue.hint и Issue.params тоже с ним.
    Возвращает тексты конвертов событий, ушедших подписчикам.
    """
    subscription = setup.bus.subscribe()
    seen_envelopes: list[str] = []

    def collect() -> None:
        while not subscription.queue.empty():
            envelope = subscription.queue.get_nowait()
            seen_envelopes.append(envelope.model_dump_json(by_alias=True))

    async def handler(ctx: OperationContext) -> None:
        await ctx.log("start without secret")
        ctx.secret(MARKER)  # регистрация в середине операции
        ctx.step("connect", Localized(code="op.step.connect", params={"token": MARKER}))
        await ctx.log(f"connecting with {MARKER}")
        ctx.progress(done=1, total=2)
        raise CodeError(
            ErrorBody(
                code="store.unreachable",
                technical=f"upload failed with {MARKER}",
                params={"store": MARKER},
                hints=["retry", f"token {MARKER}"],
                details=[
                    Issue(code="store.certificate", params={"fingerprint": MARKER}, hint=MARKER)
                ],
            )
        )

    collect()  # события подачи и старта
    op = setup.engine.submit(handler, type="store.check", title=TITLE)
    await setup.engine.wait_terminal(op.id)
    collect()  # события шага, журнала и завершения
    subscription.close()
    return seen_envelopes


async def test_marker_absent_everywhere(setup: _Setup) -> None:
    envelopes = await run_marker_operation(setup)
    operation = setup.engine.list()[0]

    raw_log = (setup.data_dir / "logs" / "operations" / f"{operation.id}.log").read_text("utf-8")
    raw_history = (setup.data_dir / "history" / "operations.jsonl").read_text("utf-8")

    # Журнал на диске: значение заменено, маркера нет.
    assert MARKER not in raw_log
    assert "***" in raw_log
    # История: технический текст ошибки без маркера.
    assert MARKER not in raw_history
    # События: ни один конверт не содержит значения.
    for envelope in envelopes:
        assert MARKER not in envelope
    assert any("***" in envelope for envelope in envelopes)
    # Объект операции: технический текст ошибки скрыт, источник назван.
    assert operation.error is not None
    assert MARKER not in (operation.error.technical or "")
    assert "CodeError" not in (operation.error.technical or "")
    assert operation.error.code == "store.unreachable"
    # Тело ошибки целиком: параметры, подсказки и подробности — через фильтр.
    assert operation.error.params == {"store": "***"}
    assert operation.error.hints == ["retry", "token ***"]
    detail = operation.error.details[0]
    assert detail.hint == "***"
    assert detail.params == {"fingerprint": "***"}
    # Параметры шага скрыты тем же фильтром.
    step = next(s for s in operation.steps if s.id == "connect")
    assert step.title.params == {"token": "***"}
    # Значение забыто после операции.
    assert setup.engine.scrubber.contains_registered(MARKER) is False


async def test_cli_failure_output_secret_is_scrubbed(
    setup: _Setup, client: httpx.AsyncClient
) -> None:
    """Упавший вызов CLI: маркер в выводе скрыт в карточке, истории, событиях и API."""
    subscription = setup.bus.subscribe()
    seen_envelopes: list[str] = []

    def collect() -> None:
        while not subscription.queue.empty():
            envelope = subscription.queue.get_nowait()
            seen_envelopes.append(envelope.model_dump_json(by_alias=True))

    async def handler(ctx: OperationContext) -> None:
        await ctx.log("start cli call")
        ctx.secret(MARKER)
        await ctx.log(f"calling cli, output will contain {MARKER}")
        raise SbxError(
            "sbx.command_failed",
            {"args": ["exec", "demo", "--", MARKER], "exitCode": 1},
            f"exec: sbx exited with code 1: {MARKER}",
            raw=f"error: command failed: {MARKER}\n",
            exit_code=1,
        )

    collect()
    op = setup.engine.submit(handler, type="store.check", title=TITLE)
    await setup.engine.wait_terminal(op.id)
    collect()
    subscription.close()

    operation = setup.engine.list()[0]
    raw_log = (setup.data_dir / "logs" / "operations" / f"{operation.id}.log").read_text("utf-8")
    raw_history = (setup.data_dir / "history" / "operations.jsonl").read_text("utf-8")

    assert MARKER not in raw_log
    assert MARKER not in raw_history
    assert "***" in raw_history
    assert all(MARKER not in envelope for envelope in seen_envelopes)
    assert operation.error is not None
    assert operation.error.code == "sbx.command_failed"
    assert operation.error.output == "error: command failed: ***\n"
    assert operation.error.params == {"args": ["exec", "demo", "--", "***"], "exitCode": 1}
    assert MARKER not in (operation.error.technical or "")

    card = await client.get(f"{PREFIX}/operations/{operation.id}")
    assert card.status_code == 200
    assert MARKER not in card.text
    error = card.json()["error"]
    assert error["output"] == "error: command failed: ***\n"
    assert error["params"] == {"args": ["exec", "demo", "--", "***"], "exitCode": 1}
    assert setup.engine.scrubber.contains_registered(MARKER) is False


async def test_marker_absent_in_api_log_response(setup: _Setup, client: httpx.AsyncClient) -> None:
    await run_marker_operation(setup)
    operation = setup.engine.list()[0]

    page = await client.get(f"{PREFIX}/operations/{operation.id}/log")
    assert page.status_code == 200
    assert MARKER not in page.text
    assert "***" in page.text

    text = await client.get(f"{PREFIX}/operations/{operation.id}/log", params={"format": "text"})
    assert MARKER not in text.text

    card = await client.get(f"{PREFIX}/operations/{operation.id}")
    assert card.status_code == 200
    assert MARKER not in card.text
