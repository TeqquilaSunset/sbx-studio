"""Команды SSH-доступа: аргументы, исход вызова, подделка SshFake."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import pytest

from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, OutputCallback, ProcessResult
from sbx_studio.sbx.commands.ssh import (
    SshCommands,
    setup_ssh_args,
    setup_ssh_remove_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


class Host(SshCommands):
    """Хост-заглушка примеси: записывает аргументы, таймаут и колбэк."""

    def __init__(self, result: ProcessResult | None = None) -> None:
        self.result = result or ProcessResult(
            exit_code=0, stdout="configured", stderr="", duration_ms=1
        )
        self.calls: list[tuple[list[str], float | None, OutputCallback | None]] = []

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = TIMEOUT_NORMAL_S,
        on_output: OutputCallback | None = None,
    ) -> ProcessResult:
        del stdin
        self.calls.append((list(args), timeout, on_output))
        return self.result


def test_arg_builders_are_stable() -> None:
    assert setup_ssh_args() == ["setup", "ssh"]
    assert setup_ssh_remove_args() == ["setup", "ssh", "remove"]


def test_commands_pass_args_timeout_and_output_callback() -> None:
    host = Host()
    lines: list[tuple[str, str]] = []

    def callback(stream: str, line: str) -> None:
        lines.append((stream, line))

    host.setup_ssh(on_output=callback)
    host.remove_ssh()

    assert host.calls[0] == (["setup", "ssh"], TIMEOUT_NORMAL_S, callback)
    assert host.calls[1] == (["setup", "ssh", "remove"], TIMEOUT_NORMAL_S, None)
    assert lines == []


def test_nonzero_exit_is_command_failed() -> None:
    host = Host(ProcessResult(exit_code=2, stdout="", stderr="boom", duration_ms=1))

    with pytest.raises(SbxError) as caught:
        host.setup_ssh()

    assert caught.value.body.code == "sbx.command_failed"
    assert caught.value.exit_code == 2
    assert caught.value.body.params["args"] == ["setup", "ssh"]


def _ssh_status(fake: FakeSbx) -> str:
    report = fake.diagnose()
    check = next(item for item in report.checks if item.id == "ssh-client-config")
    return check.status


def test_fake_setup_and_remove_emit_lines_and_keep_state_in_memory() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))
    setup_lines: list[tuple[str, str]] = []

    fake.setup_ssh(on_output=lambda stream, line: setup_lines.append((stream, line)))

    assert setup_lines
    assert all(stream == "stdout" for stream, _line in setup_lines)
    assert fake.ssh_configured is True
    assert _ssh_status(fake) == "pass"

    remove_lines: list[tuple[str, str]] = []
    fake.remove_ssh(on_output=lambda stream, line: remove_lines.append((stream, line)))

    assert remove_lines
    assert fake.ssh_configured is False
    assert _ssh_status(fake) == "fail"


def test_fake_diagnose_keeps_record_until_state_changes() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))

    assert fake.ssh_configured is None
    assert _ssh_status(fake) == "pass"

    fake.remove_ssh()
    assert _ssh_status(fake) == "fail"

    fake.setup_ssh()
    assert _ssh_status(fake) == "pass"
