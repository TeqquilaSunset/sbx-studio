"""Команда внешнего терминала песочницы (``sandboxes/terminal.py``, FR-SBX-08)."""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.platform.terminal import TerminalError, TerminalWindow
from sbx_studio.sandboxes import terminal as module
from sbx_studio.sandboxes.terminal import (
    TerminalSession,
    connection_command,
    open_sandbox_terminal,
    terminal_command,
    terminal_cwd,
)
from sbx_studio.shared.problems import CodeError


def test_agent_session_command() -> None:
    assert terminal_command("sbx.exe", "demo", "agent") == ["sbx.exe", "run", "--name", "demo"]


def test_shell_session_command() -> None:
    assert terminal_command("sbx.exe", "demo", "shell") == [
        "sbx.exe",
        "exec",
        "-it",
        "demo",
        "bash",
    ]


def test_opencode_session_command() -> None:
    assert terminal_command("sbx.exe", "demo", "opencode") == [
        "sbx.exe",
        "exec",
        "-it",
        "demo",
        "--",
        "opencode",
    ]


@pytest.mark.parametrize(
    "name",
    [
        "",
        "a",
        "default",
        "CON",
        "com1.txt",
        "demo sandbox",
        "demo&calc",
        'de"mo',
        "demo;ls",
        "../demo",
        "demo/..",
    ],
)
@pytest.mark.parametrize("session", ["agent", "shell", "opencode"])
def test_invalid_name_rejected_before_command(name: str, session: TerminalSession) -> None:
    with pytest.raises(CodeError) as caught:
        terminal_command("sbx.exe", name, session)
    assert caught.value.body.code == "sandbox.name_invalid"
    assert caught.value.body.params["name"] == name
    assert caught.value.body.params["reason"]


def test_connection_commands() -> None:
    assert connection_command("demo", "agent") == "sbx run --name demo"
    assert connection_command("demo", "shell") == "sbx exec -it demo bash"
    assert connection_command("demo", "opencode") == "sbx exec -it demo -- opencode"


def test_cwd_only_for_existing_folder(tmp_path: Path) -> None:
    assert terminal_cwd(None) is None
    assert terminal_cwd("") is None
    assert terminal_cwd(str(tmp_path / "missing")) is None
    assert terminal_cwd(str(tmp_path)) == tmp_path


def test_prefix_of_several_parts_is_not_an_executable(tmp_path: Path) -> None:
    del tmp_path
    with pytest.raises(TerminalError, match="single executable"):
        open_sandbox_terminal(["python", "fake_sbx.py"], "demo", "agent")


def test_missing_executable_reported(tmp_path: Path) -> None:
    missing = tmp_path / "sbx.exe"
    with pytest.raises(TerminalError, match="sandbox CLI not found"):
        open_sandbox_terminal([str(missing)], "demo", "agent")


@pytest.mark.parametrize(
    ("session", "expected"),
    [
        ("agent", ["sbx.exe", "run", "--name", "demo"]),
        ("shell", ["sbx.exe", "exec", "-it", "demo", "bash"]),
        ("opencode", ["sbx.exe", "exec", "-it", "demo", "--", "opencode"]),
    ],
)
def test_opens_window_with_built_command(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    session: TerminalSession,
    expected: list[str],
) -> None:
    executable = tmp_path / "sbx.exe"
    executable.write_bytes(b"")
    opened: dict[str, object] = {}

    def fake_open_terminal(
        argv: list[str], *, title: str, cwd: Path | None = None
    ) -> TerminalWindow:
        opened.update(argv=argv, title=title, cwd=cwd)
        return TerminalWindow(kind="windows_terminal")

    monkeypatch.setattr(module, "open_terminal", fake_open_terminal)
    window = open_sandbox_terminal([str(executable)], "demo", session, cwd=tmp_path)
    assert window.kind == "windows_terminal"
    assert opened == {
        "argv": [str(executable), *expected[1:]],
        "title": "sbx-studio: demo",
        "cwd": tmp_path,
    }
