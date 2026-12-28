"""Перезапуск сервера агента: ошибка готовности называет песочницу и адрес (T-3.13.101)."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sandboxes import agent_server
from sbx_studio.sandboxes.agent_server import restart_agent_server
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized


class AgentClient:
    """Клиент-заглушка: остановка сервера агента без CLI."""

    def __init__(self) -> None:
        self.calls: list[str] = []

    def stop_agent_server(self, sandbox: str, *, on_output: Any = None) -> None:
        del on_output
        self.calls.append(sandbox)

    def cancel_active(self) -> int:
        return 0


def make_engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )


@pytest.mark.parametrize(
    ("address", "expected_address"),
    [(None, None), ("http://127.0.0.1:4096", "http://127.0.0.1:4096")],
)
async def test_ready_timeout_names_sandbox_and_address(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    address: str | None,
    expected_address: str | None,
) -> None:
    monkeypatch.setattr(agent_server, "AGENT_READY_TIMEOUT_S", 0.02)
    client = AgentClient()
    engine = make_engine(tmp_path)

    async def wait_ready() -> None:
        await asyncio.sleep(1)

    op = engine.submit(
        lambda ctx: restart_agent_server(
            ctx,
            cast(SbxApi, client),
            "sbx-one",
            lambda: None,
            wait_ready,
            address=address,
        ),
        type="profile.launch",
        title=Localized(code="op.profile.launch", params={"id": "demo", "title": "Demo"}),
        object="sbx-one",
    )
    done = await engine.wait_terminal(op.id)

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "launch.server_not_ready"
    assert done.error.params == {"sandbox": "sbx-one", "address": expected_address}
    assert done.error.hints == ["launch.hint.service_status"]
    assert client.calls == ["sbx-one"]
