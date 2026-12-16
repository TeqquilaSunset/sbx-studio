"""Команды запуска агента: аргументы, пароль через stdin и подделка (T-2.4.5..7)."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

import pytest

from sbx_studio.platform.processes import (
    TIMEOUT_FAST_S,
    TIMEOUT_NORMAL_S,
    OutputCallback,
    ProcessResult,
)
from sbx_studio.sbx.commands.sandboxes import (
    AGENT_PASSWORD_READER,
    WORKSPACE_LINK_TARGET,
    SandboxesCommands,
    agent_server_port_args,
    link_workspace_args,
    set_agent_password_args,
    set_agent_server_port_args,
    wake_agent_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError

MARKER = "MARKER-LAUNCH-PASSWORD-1234567890"


class CommandHost(SandboxesCommands):
    """Хост-заглушка примеси команд: запоминает аргументы, stdin и таймаут."""

    def __init__(self, *, exit_code: int = 0) -> None:
        self.exit_code = exit_code
        self.calls: list[dict[str, Any]] = []

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = TIMEOUT_NORMAL_S,
        on_output: OutputCallback | None = None,
    ) -> ProcessResult:
        self.calls.append(
            {
                "args": list(args),
                "stdin": stdin,
                "timeout": timeout,
                "on_output": on_output,
            }
        )
        return ProcessResult(
            exit_code=self.exit_code,
            stdout="",
            stderr="" if self.exit_code == 0 else "error: boom",
            duration_ms=1,
        )


def test_wake_agent_args_builder() -> None:
    assert wake_agent_args("demo") == ["exec", "demo", "--", "bash", "-lc", "true"]


def test_set_agent_password_args_has_reader_but_no_value() -> None:
    args = set_agent_password_args("demo")

    assert args == [
        "exec",
        "demo",
        "--",
        "env",
        "-u",
        "BASH_ENV",
        "bash",
        "-c",
        AGENT_PASSWORD_READER,
    ]
    assert "opencode service set password" in AGENT_PASSWORD_READER
    assert "unset SBX_PW" in AGENT_PASSWORD_READER
    assert MARKER not in " ".join(args)


def test_link_workspace_args_passes_path_as_single_argument() -> None:
    assert link_workspace_args("demo", "/c/work/my project") == [
        "exec",
        "demo",
        "--",
        "ln",
        "-sfn",
        "/c/work/my project",
        WORKSPACE_LINK_TARGET,
    ]
    assert link_workspace_args("demo", "-dash-path") == [
        "exec",
        "demo",
        "--",
        "ln",
        "-sfn",
        "--",
        "-dash-path",
        WORKSPACE_LINK_TARGET,
    ]
    assert WORKSPACE_LINK_TARGET == "/home/agent/ws"


def test_set_agent_password_sends_value_only_via_stdin() -> None:
    host = CommandHost()

    host.set_agent_password("demo", MARKER)

    assert len(host.calls) == 1
    call = host.calls[0]
    assert MARKER not in " ".join(call["args"])
    assert call["args"] == set_agent_password_args("demo")
    assert call["stdin"] == (MARKER + "\n").encode("utf-8")
    assert call["timeout"] == TIMEOUT_NORMAL_S


def test_wake_and_link_use_normal_timeout() -> None:
    host = CommandHost()

    host.wake_agent("demo")
    host.link_workspace("demo", "/c/work/data")

    assert host.calls[0]["args"] == wake_agent_args("demo")
    assert host.calls[0]["timeout"] == TIMEOUT_NORMAL_S
    assert host.calls[1]["args"] == link_workspace_args("demo", "/c/work/data")
    assert host.calls[1]["timeout"] == TIMEOUT_NORMAL_S


def test_command_failure_reports_code_without_password_value() -> None:
    host = CommandHost(exit_code=1)

    with pytest.raises(SbxError) as excinfo:
        host.set_agent_password("demo", MARKER)

    assert excinfo.value.body.code == "sbx.command_failed"
    assert MARKER not in repr(excinfo.value.body.params)
    assert excinfo.value.body.params["args"] == set_agent_password_args("demo")


def test_server_port_args_avoid_the_hook_and_carry_only_the_port() -> None:
    assert set_agent_server_port_args("demo", 5000) == [
        "exec",
        "demo",
        "--",
        "env",
        "-u",
        "BASH_ENV",
        "bash",
        "-c",
        "opencode service set port 5000",
    ]
    assert agent_server_port_args("demo") == [
        "exec",
        "demo",
        "--",
        "opencode",
        "service",
        "get",
        "port",
    ]


def test_server_port_is_set_and_read_through_the_runner() -> None:
    host = CommandHost()

    host.set_agent_server_port("demo", 5000)
    assert host.agent_server_port("demo") == ""

    assert host.calls[0]["args"] == set_agent_server_port_args("demo", 5000)
    assert host.calls[0]["timeout"] == TIMEOUT_NORMAL_S
    assert host.calls[1]["args"] == agent_server_port_args("demo")
    assert host.calls[1]["timeout"] == TIMEOUT_FAST_S


def test_fake_returns_no_record_for_new_sandbox_commands(tmp_path: Path) -> None:
    fake = FakeSbx(RecordStore(tmp_path))

    calls: tuple[tuple[Callable[[], object], list[str]], ...] = (
        (lambda: fake.wake_agent("demo"), wake_agent_args("demo")),
        (
            lambda: fake.set_agent_password("demo", MARKER),
            set_agent_password_args("demo"),
        ),
        (
            lambda: fake.link_workspace("demo", "/c/work/data"),
            link_workspace_args("demo", "/c/work/data"),
        ),
        (
            lambda: fake.set_agent_server_port("demo", 5000),
            set_agent_server_port_args("demo", 5000),
        ),
        (lambda: fake.agent_server_port("demo"), agent_server_port_args("demo")),
    )
    for action, args in calls:
        with pytest.raises(SbxError) as excinfo:
            action()
        assert excinfo.value.body.code == "sbx.demo_no_record"
        assert excinfo.value.body.params["args"] == args
        assert MARKER not in repr(excinfo.value.body.params)


def test_client_mixin_implements_protocol_methods() -> None:
    for method in (
        "wake_agent",
        "set_agent_password",
        "set_agent_server_port",
        "agent_server_port",
        "link_workspace",
    ):
        assert callable(getattr(SandboxesCommands, method))
