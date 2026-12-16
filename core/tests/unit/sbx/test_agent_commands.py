"""Команды агента: конфигурация, остановка сервера, модели и переменная окружения."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from pathlib import Path

import pytest

from sbx_studio.platform.processes import OutputCallback, ProcessResult
from sbx_studio.sbx.commands.sandboxes import (
    AGENT_CONFIG_PATH,
    SandboxesCommands,
    agent_models_args,
    printenv_var_args,
    read_agent_config_args,
    remove_agent_config_args,
    stop_agent_server_args,
    write_agent_config_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError


class _Host(SandboxesCommands):
    def __init__(self, results: list[ProcessResult]) -> None:
        self.results = list(results)
        self.calls: list[dict[str, object]] = []

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = None,
        on_output: OutputCallback | None = None,
    ) -> ProcessResult:
        del timeout, on_output
        self.calls.append({"args": list(args), "stdin": stdin})
        return self.results.pop(0)


def _ok(stdout: str = "") -> ProcessResult:
    return ProcessResult(exit_code=0, stdout=stdout, stderr="", duration_ms=1)


def test_agent_command_args_have_no_shell() -> None:
    assert write_agent_config_args("demo") == [
        "exec",
        "demo",
        "--",
        "tee",
        AGENT_CONFIG_PATH,
    ]
    assert remove_agent_config_args("demo") == [
        "exec",
        "demo",
        "--",
        "rm",
        "-f",
        AGENT_CONFIG_PATH,
    ]
    assert read_agent_config_args("demo") == [
        "exec",
        "demo",
        "--",
        "cat",
        AGENT_CONFIG_PATH,
    ]
    assert stop_agent_server_args("demo") == [
        "exec",
        "demo",
        "--",
        "pkill",
        "-u",
        "agent",
        "-f",
        "[o]pencode serve",
    ]
    assert agent_models_args("demo") == ["exec", "demo", "--", "opencode", "models"]
    assert printenv_var_args("demo", "API_KEY") == ["exec", "demo", "--", "printenv", "API_KEY"]
    for args in (
        write_agent_config_args("demo"),
        remove_agent_config_args("demo"),
        read_agent_config_args("demo"),
        stop_agent_server_args("demo"),
        agent_models_args("demo"),
        printenv_var_args("demo", "API_KEY"),
    ):
        assert "bash" not in args
        assert "sh" not in args
        assert "-c" not in args


def test_write_agent_config_passes_content_only_by_stdin() -> None:
    content = b'{"provider": {"corp": {}}}\n'
    host = _Host([_ok()])

    host.write_agent_config("demo", content)

    assert host.calls == [
        {"args": write_agent_config_args("demo"), "stdin": content},
    ]
    args = host.calls[0]["args"]
    assert isinstance(args, list)
    assert "provider" not in " ".join(str(part) for part in args)


def test_remove_stop_models_env_and_read_commands() -> None:
    host = _Host(
        [
            _ok(),
            _ok(),
            _ok("corp/model-1\ncorp/model-2\n"),
            _ok("placeholder"),
            ProcessResult(exit_code=1, stdout="", stderr="", duration_ms=1),
            _ok('{"provider": {"corp": {}}}\n'),
            ProcessResult(
                exit_code=1,
                stdout="",
                stderr=f"cat: {AGENT_CONFIG_PATH}: No such file or directory\n",
                duration_ms=1,
            ),
        ]
    )

    host.remove_agent_config("demo")
    host.stop_agent_server("demo")
    assert host.agent_models("demo") == ["corp/model-1", "corp/model-2"]
    assert host.sandbox_has_env("demo", "API_KEY") is True
    assert host.sandbox_has_env("demo", "MISSING_KEY") is False
    assert host.read_agent_config("demo") == '{"provider": {"corp": {}}}\n'
    assert host.read_agent_config("demo") is None
    assert host.calls[0]["args"] == remove_agent_config_args("demo")
    assert host.calls[1]["args"] == stop_agent_server_args("demo")
    assert host.calls[2]["args"] == agent_models_args("demo")
    assert host.calls[3]["args"] == printenv_var_args("demo", "API_KEY")
    assert host.calls[4]["args"] == printenv_var_args("demo", "MISSING_KEY")
    assert host.calls[5]["args"] == read_agent_config_args("demo")
    assert host.calls[6]["args"] == read_agent_config_args("demo")


def test_stop_agent_server_treats_pkill_exit_1_as_success() -> None:
    host = _Host([ProcessResult(exit_code=1, stdout="", stderr="", duration_ms=1)])
    host.stop_agent_server("demo")
    assert host.calls[0]["args"] == stop_agent_server_args("demo")


def test_sandbox_has_env_error_does_not_leak_output() -> None:
    marker = "MARKER-SECRET-VALUE-12345"
    host = _Host(
        [
            ProcessResult(
                exit_code=2,
                stdout=marker,
                stderr=f"error {marker}",
                duration_ms=1,
            )
        ]
    )
    with pytest.raises(SbxError) as error:
        host.sandbox_has_env("demo", "API_KEY")
    assert error.value.body.code == "sbx.command_failed"
    assert marker not in str(error.value.body)


def test_fake_sbx_agent_commands_raise_demo_no_record(tmp_path: Path) -> None:
    fake = FakeSbx(RecordStore(tmp_path))
    actions: list[Callable[[], object]] = [
        lambda: fake.write_agent_config("demo", b"{}"),
        lambda: fake.remove_agent_config("demo"),
        lambda: fake.read_agent_config("demo"),
        lambda: fake.stop_agent_server("demo"),
        lambda: fake.agent_models("demo"),
        lambda: fake.sandbox_has_env("demo", "API_KEY"),
    ]
    for action in actions:
        with pytest.raises(SbxError) as error:
            action()
        assert error.value.body.code == "sbx.demo_no_record"
