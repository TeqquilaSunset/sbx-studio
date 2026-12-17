"""Команды файлов и журнала агента: аргументы, клиент и подделка (FR-SBX-06)."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import pytest

from sbx_studio.platform.processes import (
    TIMEOUT_FAST_S,
    OutputCallback,
    ProcessResult,
)
from sbx_studio.sandboxes.files import AGENT_LOG_PATH, parse_dir_listing
from sbx_studio.sbx.commands.sandboxes import (
    SandboxCommandResult,
    SandboxesCommands,
    agent_log_tail_args,
    list_dir_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError


class _Host(SandboxesCommands):
    def __init__(self, results: list[ProcessResult]) -> None:
        self.results = list(results)
        self.calls: list[tuple[list[str], float | None, OutputCallback | None]] = []

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = None,
        on_output: OutputCallback | None = None,
    ) -> ProcessResult:
        del stdin
        self.calls.append((list(args), timeout, on_output))
        return self.results.pop(0)


def _result(
    *,
    exit_code: int | None = 0,
    stdout: str = "",
    stderr: str = "",
    cancelled: bool = False,
    timed_out: bool = False,
) -> ProcessResult:
    return ProcessResult(
        exit_code=exit_code,
        stdout=stdout,
        stderr=stderr,
        duration_ms=1,
        cancelled=cancelled,
        timed_out=timed_out,
    )


def test_list_dir_args_exact() -> None:
    assert list_dir_args("demo", "/home/agent") == [
        "exec",
        "demo",
        "--",
        "find",
        "-H",
        "/home/agent",
        "-maxdepth",
        "1",
        "-printf",
        "%y\t%s\t%T@\t%l\t%f\n",
    ]


def test_agent_log_tail_args_exact() -> None:
    assert agent_log_tail_args("demo", AGENT_LOG_PATH, 200) == [
        "exec",
        "demo",
        "--",
        "tail",
        "-n",
        "200",
        AGENT_LOG_PATH,
    ]


def test_list_dir_runs_fast_command_and_returns_raw_result() -> None:
    host = _Host([_result(exit_code=0, stdout="find output\n", stderr="")])

    result = host.list_dir("demo", "/home/agent")

    assert result == SandboxCommandResult(exit_code=0, stdout="find output\n", stderr="")
    args, timeout, _ = host.calls[0]
    assert args == list_dir_args("demo", "/home/agent")
    assert timeout == TIMEOUT_FAST_S


def test_read_file_tail_returns_nonzero_code_as_result() -> None:
    stderr = f"tail: cannot open '{AGENT_LOG_PATH}' for reading: No such file or directory\n"
    host = _Host([_result(exit_code=1, stdout="", stderr=stderr)])

    result = host.read_file_tail("demo", AGENT_LOG_PATH, 50)

    assert result == SandboxCommandResult(exit_code=1, stdout="", stderr=stderr)
    args, timeout, _ = host.calls[0]
    assert args == agent_log_tail_args("demo", AGENT_LOG_PATH, 50)
    assert timeout == TIMEOUT_FAST_S


@pytest.mark.parametrize(
    ("cancelled", "timed_out", "code"),
    [
        (True, False, "sbx.cancelled"),
        (False, True, "sbx.timeout"),
    ],
)
def test_unfinished_commands_raise_sbx_error(cancelled: bool, timed_out: bool, code: str) -> None:
    host = _Host(
        [
            _result(exit_code=None, cancelled=cancelled, timed_out=timed_out),
            _result(exit_code=None, cancelled=cancelled, timed_out=timed_out),
        ]
    )

    with pytest.raises(SbxError) as list_error:
        host.list_dir("demo", "/home/agent")
    assert list_error.value.body.code == code
    assert list_error.value.body.params["args"] == list_dir_args("demo", "/home/agent")
    assert "command did not finish" in list_error.value.body.technical

    with pytest.raises(SbxError) as tail_error:
        host.read_file_tail("demo", AGENT_LOG_PATH, 10)
    assert tail_error.value.body.code == code
    assert tail_error.value.body.params["args"] == agent_log_tail_args("demo", AGENT_LOG_PATH, 10)


def test_commands_forward_only_stderr_to_output_callback() -> None:
    seen: list[tuple[str, str]] = []

    def on_output(stream: str, line: str) -> None:
        seen.append((stream, line))

    host = _Host([_result()])
    host.list_dir("demo", "/", on_output=on_output)

    callback = host.calls[0][2]
    assert callback is not None
    callback("stdout", "ignored")
    callback("stderr", "kept")
    assert seen == [("stderr", "kept")]


def test_fake_list_dir_demo_tree(tmp_path: Path) -> None:
    fake = FakeSbx(RecordStore(tmp_path))

    root = fake.list_dir("demo", "/")
    assert root.exit_code == 0
    assert root.stderr == ""
    assert [entry.name for entry in parse_dir_listing("/", root.stdout)] == ["home", "usr"]

    home = fake.list_dir("demo", "/home/agent")
    assert home.exit_code == 0
    home_entries = parse_dir_listing("/home/agent", home.stdout)
    assert any(entry.kind == "link" and entry.target == "/etc/hostname" for entry in home_entries)
    assert any(" " in entry.name for entry in home_entries)

    workspace = fake.list_dir("demo", "/home/agent/workspace")
    assert workspace.exit_code == 0
    assert parse_dir_listing("/home/agent/workspace", workspace.stdout)


def test_fake_list_dir_file_path_and_missing_path(tmp_path: Path) -> None:
    fake = FakeSbx(RecordStore(tmp_path))

    file_result = fake.list_dir("demo", "/home/agent/AGENTS.md")
    assert file_result.exit_code == 0
    assert file_result.stdout.split("\t", 1)[0] == "f"
    with pytest.raises(CodeError) as error:
        parse_dir_listing("/home/agent/AGENTS.md", file_result.stdout)
    assert error.value.body.code == "sandbox.files.not_dir"

    missing = fake.list_dir("demo", "/home/agent/нет-такого")
    assert missing.exit_code == 1
    assert missing.stderr == "find: '/home/agent/нет-такого': No such file or directory\n"


def test_fake_read_file_tail(tmp_path: Path) -> None:
    fake = FakeSbx(RecordStore(tmp_path))

    full = fake.read_file_tail("demo", AGENT_LOG_PATH, 200)
    assert full.exit_code == 0
    lines = full.stdout.splitlines()
    assert len(lines) == 3
    assert lines[0] == "2026-12-17 10:12:01 INFO service listening on http://0.0.0.0:4096"

    short = fake.read_file_tail("demo", AGENT_LOG_PATH, 2)
    assert len(short.stdout.splitlines()) == 2

    missing = fake.read_file_tail("demo", "/home/agent/no.log", 10)
    assert missing.exit_code == 1
    assert (
        missing.stderr
        == "tail: cannot open '/home/agent/no.log' for reading: No such file or directory\n"
    )


def test_client_mixin_implements_files_methods() -> None:
    for method in ("list_dir", "read_file_tail"):
        assert callable(getattr(SandboxesCommands, method))
