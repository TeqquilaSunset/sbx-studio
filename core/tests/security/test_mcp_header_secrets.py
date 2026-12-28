"""Заголовки MCP: процесс получает настоящее значение, наружу оно не уходит (P2-23)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.pipeline.runtime import call_cli
from sbx_studio.platform.processes import CommandEvent, ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.scrubber import MASK, SecretScrubber
from sbx_studio.shared.text import Localized

HEADER = "Authorization: Bearer abc"
ARGS = [
    "mcp",
    "add",
    "srv",
    "--url",
    "https://mcp.example.test/mcp",
    "--header",
    HEADER,
    "--skip-auth",
]


def _script(tmp_path: Path, *, exit_code: int) -> list[str]:
    script = tmp_path / f"fake_sbx_{exit_code}.py"
    script.write_text(
        "import json, pathlib, sys\n"
        f"pathlib.Path({str(tmp_path / 'argv.json')!r}).write_text(\n"
        "    json.dumps(sys.argv[1:]), encoding='utf-8'\n"
        ")\n"
        f"sys.exit({exit_code})\n",
        encoding="utf-8",
    )
    return [sys.executable, str(script)]


def test_mcp_add_sends_real_header_to_process(tmp_path: Path) -> None:
    scrubber = SecretScrubber()
    events: list[CommandEvent] = []
    runner = ProcessRunner(scrubber=scrubber, on_event=events.append)
    client = SbxClient(runner=runner, executable=_script(tmp_path, exit_code=0))

    client.mcp_add(ARGS)

    received = json.loads((tmp_path / "argv.json").read_text(encoding="utf-8"))
    assert received == ARGS
    joined = " ".join(events[0].args)
    assert "Bearer abc" not in joined
    assert any(MASK in arg for arg in events[0].args)


def test_mcp_add_error_body_hides_header_value(tmp_path: Path) -> None:
    scrubber = SecretScrubber()
    client = SbxClient(
        runner=ProcessRunner(scrubber=scrubber),
        executable=_script(tmp_path, exit_code=1),
    )

    with pytest.raises(SbxError) as exc:
        client.mcp_add(ARGS)

    assert exc.value.body.code == "sbx.command_failed"
    assert exc.value.body.params["args"] == [
        "mcp",
        "add",
        "srv",
        "--url",
        "https://mcp.example.test/mcp",
        "--header",
        "Authorization: ***",
        "--skip-auth",
    ]
    assert "Bearer abc" not in json.dumps(exc.value.body.model_dump(mode="json"))
    assert "Bearer abc" not in exc.value.raw


async def test_start_failed_error_and_journal_hide_header_value(tmp_path: Path) -> None:
    """Сбой запуска CLI не оставляет значение заголовка в теле ошибки и журнале."""
    marker = "header-marker-987654321"
    args = [
        "mcp",
        "add",
        "srv",
        "--url",
        "https://mcp.example.test/mcp",
        "--header",
        f"Authorization: Bearer {marker}",
        "--skip-auth",
    ]
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )
    client = SbxClient(runner=ProcessRunner(), executable="missing-sbx-xyz")

    async def handler(ctx: OperationContext) -> None:
        await call_cli(ctx, client, client.mcp_add, args)

    op = engine.submit(
        handler,
        type="mcp.add",
        title=Localized(code="op.mcp.add", params={"name": "srv"}),
    )
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sbx.start_failed"
    assert done.error.params["args"] == [
        "mcp",
        "add",
        "srv",
        "--url",
        "https://mcp.example.test/mcp",
        "--header",
        "Authorization: ***",
        "--skip-auth",
    ]
    body_dump = json.dumps(done.error.model_dump(mode="json"))
    assert marker not in body_dump
    raw_history = (tmp_path / "history" / "operations.jsonl").read_text(encoding="utf-8")
    assert marker not in raw_history
    assert marker not in engine.logs.read_text(op.id)
