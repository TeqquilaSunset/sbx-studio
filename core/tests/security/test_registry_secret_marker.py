"""Автотест с маркером учётных данных реестра (FR-REG-02, FR-SEC-09, NFR-SEC-07).

Значение передаётся в ``sbx secret set --registry`` только стандартным вводом;
поддельный sbx повторяет его в оба канала (худший случай). Проверяется, что
маркера нет в аргументах процесса, техническом тексте ошибок, журнале ядра,
журнале, истории, событиях операции и файлах каталога данных.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sys
from pathlib import Path

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.platform.processes import CommandEvent, ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.secrets import RegistrySecretSpec, set_registry_secret_args
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.scrubber import MASK, SecretScrubber
from sbx_studio.shared.text import Localized

REPO_ROOT = Path(__file__).resolve().parents[3]
FAKE_SCRIPT = REPO_ROOT / "tools" / "fake_sbx.py"
MARKER = "registry-secret-MARKER-9876543210abcdef"
SPEC = RegistrySecretSpec(
    registry="registry.example.com:5000",
    username="deploy",
    force=True,
)


def _write_record(directory: Path, name: str, args: list[str], *, exit_code: int = 0) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    (directory / f"{name}.json").write_text(
        json.dumps(
            {
                "tool": "sbx",
                "version": "v0.56.0",
                "args": args,
                "exitCode": exit_code,
                "durationMs": 10,
                "stdout": "",
                "stderr": "",
                "recordedAt": "2026-12-14T16:00:00Z",
                "redactions": [],
            }
        ),
        encoding="utf-8",
    )


def test_marker_value_never_leaks_after_registry_secret_call(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    records = tmp_path / "records"
    _write_record(records, "secret-set-registry", set_registry_secret_args(SPEC))

    scrubber = SecretScrubber()
    assert scrubber.register(MARKER) is True
    events: list[CommandEvent] = []
    runner = ProcessRunner(scrubber=scrubber, on_event=events.append)
    client = SbxClient(
        runner=runner,
        executable=[sys.executable, str(FAKE_SCRIPT)],
        env_extra={
            "FAKE_SBX_ECHO_STDIN": "1",
            "FAKE_SBX_FIXTURES": str(records),
        },
    )
    lines: list[tuple[str, str]] = []

    def collect_output(stream: str, line: str) -> None:
        lines.append((stream, line))

    with caplog.at_level(logging.INFO, logger="sbx_studio.sbx.cmd"):
        client.set_registry_secret(SPEC, MARKER, on_output=collect_output)

    # Подделка печатает stdin в оба канала — сокрытие обязано убрать маркер.
    assert "stdin:" in "\n".join(line for _, line in lines)
    assert MARKER not in "\n".join(line for _, line in lines)
    assert MASK in "\n".join(line for _, line in lines)

    # Аргументы событий и процесса — без значения; маркер передавался только stdin.
    assert events
    expected = set_registry_secret_args(SPEC)
    assert all(event.args[-len(expected) :] == expected for event in events)
    assert all(MARKER not in " ".join(event.args) for event in events)
    assert MARKER not in " ".join(expected)

    messages = [record.getMessage() for record in caplog.records]
    assert messages, "core journal must record the call"
    assert all(MARKER not in message for message in messages)


def test_marker_absent_from_error_technical_output_and_args(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    failing_spec = RegistrySecretSpec(registry=SPEC.registry, username=SPEC.username, force=False)
    records = tmp_path / "records"
    _write_record(
        records,
        "secret-set-registry-fail",
        set_registry_secret_args(failing_spec),
        exit_code=1,
    )

    scrubber = SecretScrubber()
    scrubber.register(MARKER)
    runner = ProcessRunner(scrubber=scrubber)
    client = SbxClient(
        runner=runner,
        executable=[sys.executable, str(FAKE_SCRIPT)],
        env_extra={
            "FAKE_SBX_ECHO_STDIN": "1",
            "FAKE_SBX_FIXTURES": str(records),
        },
    )

    with (
        caplog.at_level(logging.INFO, logger="sbx_studio.sbx.cmd"),
        pytest.raises(SbxError) as caught,
    ):
        client.set_registry_secret(failing_spec, MARKER)

    body = caught.value.body
    assert body.code == "sbx.command_failed"
    assert caught.value.exit_code == 1
    assert MARKER not in body.technical
    assert MARKER not in body.output
    assert MASK in body.output
    assert MARKER not in str(body.params)
    assert MARKER not in str(caught.value)
    assert MARKER not in caught.value.raw
    args = body.params["args"]
    assert isinstance(args, list)
    assert args == set_registry_secret_args(failing_spec)
    assert all(MARKER not in str(item) for item in args)

    messages = [record.getMessage() for record in caplog.records]
    assert messages
    assert all(MARKER not in message for message in messages)


async def test_operation_logs_history_events_and_files_have_no_marker(tmp_path: Path) -> None:
    records = tmp_path / "records"
    _write_record(records, "secret-set-registry", set_registry_secret_args(SPEC))
    data_dir = tmp_path / "data"
    bus = EventBus()
    scrubber = SecretScrubber()
    engine = OperationEngine(
        bus,
        OperationLogs(data_dir),
        OperationHistory(data_dir),
        scrubber,
    )
    client = SbxClient(
        runner=ProcessRunner(scrubber=scrubber),
        executable=[sys.executable, str(FAKE_SCRIPT)],
        env_extra={
            "FAKE_SBX_ECHO_STDIN": "1",
            "FAKE_SBX_FIXTURES": str(records),
        },
    )
    subscription = bus.subscribe()
    seen_envelopes: list[str] = []

    def collect() -> None:
        while not subscription.queue.empty():
            envelope = subscription.queue.get_nowait()
            seen_envelopes.append(envelope.model_dump_json(by_alias=True))

    async def handler(ctx: OperationContext) -> None:
        ctx.secret(MARKER)
        await ctx.log(f"writing registry secret: {MARKER}")
        await asyncio.to_thread(client.set_registry_secret, SPEC, MARKER)

    collect()
    op = engine.submit(
        handler,
        type="secret.set",
        title=Localized(code="op.secret.set", params={"env": "REGISTRY"}),
        object="registry",
        cancellable=True,
    )
    done = await engine.wait_terminal(op.id)
    collect()
    subscription.close()

    assert done.status is OperationStatus.SUCCEEDED
    raw_log = (data_dir / "logs" / "operations" / f"{op.id}.log").read_text("utf-8")
    raw_history = (data_dir / "history" / "operations.jsonl").read_text("utf-8")
    assert MARKER not in raw_log
    assert MASK in raw_log
    assert MARKER not in raw_history
    assert seen_envelopes
    assert all(MARKER not in envelope for envelope in seen_envelopes)
    assert any(MASK in envelope for envelope in seen_envelopes)

    for path in data_dir.rglob("*"):
        if path.is_file():
            content = path.read_bytes().decode("utf-8", errors="replace")
            assert MARKER not in content, path
    assert scrubber.contains_registered(MARKER) is False


async def test_failed_operation_error_technical_and_history_have_no_marker(
    tmp_path: Path,
) -> None:
    failing_spec = RegistrySecretSpec(registry=SPEC.registry, username=SPEC.username, force=False)
    records = tmp_path / "records"
    _write_record(
        records,
        "secret-set-registry-fail",
        set_registry_secret_args(failing_spec),
        exit_code=1,
    )
    data_dir = tmp_path / "data"
    bus = EventBus()
    scrubber = SecretScrubber()
    engine = OperationEngine(
        bus,
        OperationLogs(data_dir),
        OperationHistory(data_dir),
        scrubber,
    )
    client = SbxClient(
        runner=ProcessRunner(scrubber=scrubber),
        executable=[sys.executable, str(FAKE_SCRIPT)],
        env_extra={
            "FAKE_SBX_ECHO_STDIN": "1",
            "FAKE_SBX_FIXTURES": str(records),
        },
    )
    subscription = bus.subscribe()
    seen_envelopes: list[str] = []

    def collect() -> None:
        while not subscription.queue.empty():
            envelope = subscription.queue.get_nowait()
            seen_envelopes.append(envelope.model_dump_json(by_alias=True))

    async def handler(ctx: OperationContext) -> None:
        ctx.secret(MARKER)
        await ctx.log(f"writing registry secret: {MARKER}")
        await asyncio.to_thread(client.set_registry_secret, failing_spec, MARKER)

    collect()
    op = engine.submit(
        handler,
        type="secret.set",
        title=Localized(code="op.secret.set", params={"env": "REGISTRY"}),
        object="registry",
        cancellable=True,
    )
    done = await engine.wait_terminal(op.id)
    collect()
    subscription.close()

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sbx.command_failed"
    assert MARKER not in done.error.technical
    assert MARKER not in done.error.output
    assert MASK in done.error.output
    assert seen_envelopes
    assert all(MARKER not in envelope for envelope in seen_envelopes)
    raw_log = (data_dir / "logs" / "operations" / f"{op.id}.log").read_text("utf-8")
    raw_history = (data_dir / "history" / "operations.jsonl").read_text("utf-8")
    assert MARKER not in raw_log
    assert MASK in raw_log
    assert MARKER not in raw_history

    for path in data_dir.rglob("*"):
        if path.is_file():
            content = path.read_bytes().decode("utf-8", errors="replace")
            assert MARKER not in content, path
    assert scrubber.contains_registered(MARKER) is False
