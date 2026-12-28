"""Источники сеансов терминала: настоящий ``sbx`` и демо-оболочка (T-3.3.1, 10.60, NFR-SEC-13)."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, ClassVar, cast

import pytest

from sbx_studio.pty import source as source_module
from sbx_studio.pty.service import PtySessionKind
from sbx_studio.pty.source import DemoTerminalSource, SbxTerminalSource
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.problems import CodeError

SESSION_ARGV = {
    "agent": ["run", "--name", "demo"],
    "shell": ["exec", "-it", "demo", "bash"],
    "opencode": ["exec", "-it", "demo", "--", "opencode"],
}


class PrefixClient:
    """Клиент с путём к CLI: ``prefix`` — метод, как у настоящего клиента."""

    def __init__(self, prefix: Sequence[str] = ("C:/Tools/sbx.exe",)) -> None:
        self._prefix = list(prefix)

    def prefix(self) -> list[str]:
        return list(self._prefix)


class NoPrefixClient:
    """Подделка демо-режима: атрибута ``prefix`` нет."""


class RecordingSession:
    """Подмена ``PtySession``: запоминает аргументы и не запускает процесс."""

    instances: ClassVar[list[RecordingSession]] = []

    def __init__(self, argv: Sequence[str], **kwargs: Any) -> None:
        self.argv = list(argv)
        self.kwargs = kwargs
        type(self).instances.append(self)


@pytest.fixture
def session_factory(monkeypatch: pytest.MonkeyPatch) -> type[RecordingSession]:
    RecordingSession.instances = []
    monkeypatch.setattr(source_module, "PtySession", RecordingSession)
    return RecordingSession


@pytest.mark.parametrize(("session", "command"), SESSION_ARGV.items())
def test_sbx_source_passes_prefix_and_session_command(
    session_factory: type[RecordingSession],
    session: PtySessionKind,
    command: list[str],
) -> None:
    source = SbxTerminalSource(cast(SbxApi, PrefixClient(("C:/Tools/sbx.exe",))))
    outputs: list[str] = []
    exits: list[int | None] = []

    handle = source.open(
        "demo",
        session,
        rows=24,
        cols=80,
        on_output=outputs.append,
        on_exit=exits.append,
    )

    assert len(session_factory.instances) == 1
    created = session_factory.instances[0]
    assert cast(Any, handle) is created
    assert created.argv == ["C:/Tools/sbx.exe", *command]
    assert created.kwargs["rows"] == 24
    assert created.kwargs["cols"] == 80
    assert created.kwargs["on_output"] is not None
    assert created.kwargs["on_exit"] is not None
    assert "cwd" not in created.kwargs


def test_sbx_source_removes_no_color_but_keeps_telemetry_off(
    session_factory: type[RecordingSession],
) -> None:
    source = SbxTerminalSource(cast(SbxApi, PrefixClient()))
    source.open(
        "demo",
        "shell",
        rows=30,
        cols=100,
        on_output=lambda chunk: None,
        on_exit=lambda code: None,
    )

    env = session_factory.instances[0].kwargs["env"]
    assert isinstance(env, dict)
    assert "NO_COLOR" not in env
    assert env["SBX_NO_TELEMETRY"] == "1"


def test_sbx_source_without_prefix_is_demo_conflict(
    session_factory: type[RecordingSession],
) -> None:
    source = SbxTerminalSource(cast(SbxApi, NoPrefixClient()))

    with pytest.raises(CodeError) as caught:
        source.open(
            "demo",
            "shell",
            rows=30,
            cols=100,
            on_output=lambda chunk: None,
            on_exit=lambda code: None,
        )

    assert caught.value.body.code == "system.demo"
    assert caught.value.body.params == {"name": "demo"}
    assert session_factory.instances == []


def _open_demo(
    session: PtySessionKind = "shell",
    *,
    sandbox: str = "demo",
    rows: int = 30,
    cols: int = 100,
) -> tuple[Any, list[str], list[int | None]]:
    outputs: list[str] = []
    exits: list[int | None] = []
    handle = DemoTerminalSource().open(
        sandbox,
        session,
        rows=rows,
        cols=cols,
        on_output=outputs.append,
        on_exit=exits.append,
    )
    return handle, outputs, exits


@pytest.mark.parametrize(
    ("session", "expected"),
    [
        ("shell", "sbx-studio demo shell\r\nbash-5.2$ "),
        (
            "agent",
            "✓ sandbox demo — started\r\n"
            "○ shell — starting in sandbox demo\r\n"
            "workspace none\r\n"
            "bash-5.2$ ",
        ),
        ("opencode", "OpenCode (demo)\r\nbash-5.2$ "),
    ],
)
def test_demo_opening_lines(session: PtySessionKind, expected: str) -> None:
    handle, outputs, exits = _open_demo(session)

    assert "".join(outputs) == expected
    assert handle.is_alive()
    assert handle.exit_code() is None
    assert exits == []


def test_demo_echo_and_printable_input() -> None:
    handle, outputs, _ = _open_demo()
    outputs.clear()

    handle.write("ab")
    handle.write("c")

    assert "".join(outputs) == "abc"
    assert handle.is_alive()


def test_demo_backspace_removes_last_character() -> None:
    handle, outputs, _ = _open_demo()
    outputs.clear()

    handle.write("lx\x7fs\r")

    assert "".join(outputs) == "lx\b \bs\r\napp  data  README.md\r\nbash-5.2$ "
    assert handle.is_alive()


def test_demo_backspace_on_empty_line_ignored() -> None:
    handle, outputs, _ = _open_demo()
    outputs.clear()

    handle.write("\x7f")

    assert outputs == []
    assert handle.is_alive()


def test_demo_ctrl_c_character_clears_line() -> None:
    handle, outputs, exits = _open_demo()
    outputs.clear()

    handle.write("ab\x03")
    assert "".join(outputs) == "ab^C\r\nbash-5.2$ "

    outputs.clear()
    handle.write("ls\r")
    assert "".join(outputs) == "ls\r\napp  data  README.md\r\nbash-5.2$ "
    assert exits == []
    assert handle.is_alive()


def test_demo_ctrl_c_method_clears_line() -> None:
    handle, outputs, exits = _open_demo()
    handle.write("ab")
    outputs.clear()

    handle.ctrl_c()
    assert "".join(outputs) == "^C\r\nbash-5.2$ "

    outputs.clear()
    handle.write("pwd\r")
    assert "".join(outputs) == "pwd\r\n/workspace\r\nbash-5.2$ "
    assert exits == []
    assert handle.is_alive()


@pytest.mark.parametrize(
    ("typed", "expected"),
    [
        ("ls -la\r", "ls -la\r\napp  data  README.md\r\nbash-5.2$ "),
        ("pwd\r", "pwd\r\n/workspace\r\nbash-5.2$ "),
        ("whoami\r", "whoami\r\ndev\r\nbash-5.2$ "),
        ("clear\r", "clear\r\n\x1b[2J\x1b[Hbash-5.2$ "),
        ("\r", "\r\nbash-5.2$ "),
        ("oops arg\r", "oops arg\r\nbash: oops: command not found\r\nbash-5.2$ "),
    ],
)
def test_demo_commands(typed: str, expected: str) -> None:
    handle, outputs, exits = _open_demo()
    outputs.clear()

    handle.write(typed)

    assert "".join(outputs) == expected
    assert exits == []
    assert handle.is_alive()


def test_demo_help_lists_commands_line_by_line() -> None:
    handle, outputs, _ = _open_demo()
    outputs.clear()

    handle.write("help\r")

    text = "".join(outputs)
    assert text.startswith("help\r\n")
    assert text.endswith("\r\nbash-5.2$ ")
    for command in ("help", "ls", "pwd", "whoami", "clear", "exit"):
        assert f"\r\n{command}\r\n" in f"\r\n{text}"


def test_demo_exit_reports_code_once() -> None:
    handle, outputs, exits = _open_demo()
    outputs.clear()

    handle.write("exit\r")

    assert "".join(outputs) == "exit\r\nlogout\r\n"
    assert exits == [0]
    assert not handle.is_alive()
    assert handle.exit_code() == 0

    handle.close()
    assert exits == [0]
    assert handle.exit_code() == 0

    outputs.clear()
    handle.write("ls\r")
    handle.ctrl_c()
    assert outputs == []


def test_demo_close_without_exit_reports_none_once() -> None:
    handle, _, exits = _open_demo()

    handle.close()

    assert exits == [None]
    assert not handle.is_alive()
    assert handle.exit_code() is None

    handle.close()
    assert exits == [None]


def test_demo_resize_remembers_size() -> None:
    handle, _, _ = _open_demo(rows=30, cols=100)

    handle.resize(40, 120)

    props = cast(Any, handle)
    assert props.rows == 40
    assert props.cols == 120


def test_demo_ignores_other_control_characters() -> None:
    handle, outputs, _ = _open_demo()
    outputs.clear()

    handle.write("\x01\x02\x1b")

    assert outputs == []
    assert handle.is_alive()
