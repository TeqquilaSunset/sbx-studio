"""Команда внешнего терминала песочницы (``sandboxes/terminal.py``, FR-SBX-08)."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import ClassVar, cast

import pytest

from sbx_studio.platform.terminal import TerminalError, TerminalWindow
from sbx_studio.sandboxes import terminal as module
from sbx_studio.sandboxes.terminal import (
    SandboxTerminal,
    TerminalSession,
    client_prefix,
    connection_command,
    open_sandbox_terminal,
    open_terminal_for,
    terminal_command,
    terminal_cwd,
)
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxInfo
from sbx_studio.shared.problems import CodeError, ErrorBody


class StubClient:
    """Клиент-заглушка: ``inspect`` из словаря, ``prefix`` — путь к CLI."""

    def __init__(self, infos: dict[str, SandboxInfo], prefix: Sequence[str]) -> None:
        self.infos = infos
        self.prefix = list(prefix)
        self.inspected: list[str] = []
        self.error: CodeError | None = None

    def inspect(self, name: str) -> SandboxInfo:
        self.inspected.append(name)
        if self.error is not None:
            raise self.error
        return self.infos[name].model_copy(deep=True)


class NoPrefixClient:
    """Подделка без CLI (демо-режим): ``inspect`` отвечает, ``prefix`` нет."""

    def __init__(self, info: SandboxInfo) -> None:
        self.info = info
        self.inspected: list[str] = []

    def inspect(self, name: str) -> SandboxInfo:
        self.inspected.append(name)
        return self.info.model_copy(deep=True)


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


@pytest.mark.parametrize(
    ("session", "expected_command"),
    [
        ("agent", "sbx run --name demo"),
        ("shell", "sbx exec -it demo bash"),
        ("opencode", "sbx exec -it demo -- opencode"),
    ],
)
def test_open_terminal_for_opens_window_with_workspace_cwd(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    session: TerminalSession,
    expected_command: str,
) -> None:
    workspace = tmp_path / "work"
    workspace.mkdir()
    prefix = ["C:/Tools/sbx.exe"]
    stub = StubClient({"demo": SandboxInfo(name="demo", workspace=str(workspace))}, prefix)
    client = cast(SbxApi, stub)
    opened: dict[str, object] = {}

    def fake_open_sandbox_terminal(
        base: Sequence[str],
        name: str,
        chosen: TerminalSession,
        *,
        cwd: Path | None = None,
    ) -> TerminalWindow:
        opened.update(prefix=list(base), name=name, session=chosen, cwd=cwd)
        return TerminalWindow(kind="console")

    monkeypatch.setattr(module, "open_sandbox_terminal", fake_open_sandbox_terminal)
    result = open_terminal_for(client, "demo", session)
    assert opened == {
        "prefix": prefix,
        "name": "demo",
        "session": session,
        "cwd": workspace,
    }
    assert result == SandboxTerminal(
        sandbox="demo",
        session=session,
        kind="console",
        command=expected_command,
    )


def test_open_terminal_for_without_prefix_is_demo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stub = NoPrefixClient(SandboxInfo(name="demo"))
    client = cast(SbxApi, stub)
    opened: list[object] = []

    def fake_open_sandbox_terminal(*args: object, **kwargs: object) -> TerminalWindow:
        opened.append((args, kwargs))
        return TerminalWindow(kind="windows_terminal")

    monkeypatch.setattr(module, "open_sandbox_terminal", fake_open_sandbox_terminal)
    with pytest.raises(CodeError) as caught:
        open_terminal_for(client, "demo", "agent")
    assert caught.value.body.code == "system.demo"
    assert caught.value.body.params == {"name": "demo"}
    assert stub.inspected == ["demo"]
    assert opened == []


@pytest.mark.parametrize("name", ["bad name", "demo;ls"])
def test_open_terminal_for_rejects_invalid_name(
    monkeypatch: pytest.MonkeyPatch,
    name: str,
) -> None:
    client = cast(
        SbxApi,
        StubClient({name: SandboxInfo(name=name)}, ["C:/Tools/sbx.exe"]),
    )
    opened: list[object] = []

    def fake_open_sandbox_terminal(*args: object, **kwargs: object) -> TerminalWindow:
        opened.append((args, kwargs))
        return TerminalWindow(kind="windows_terminal")

    monkeypatch.setattr(module, "open_sandbox_terminal", fake_open_sandbox_terminal)
    with pytest.raises(CodeError) as caught:
        open_terminal_for(client, name, "agent")
    assert caught.value.body.code == "sandbox.name_invalid"
    assert opened == []


def test_open_terminal_for_inspect_error_passes_through(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stub = StubClient({"demo": SandboxInfo(name="demo")}, ["C:/Tools/sbx.exe"])
    error = CodeError(ErrorBody(code="sbx.command_failed", technical="inspect failed"))
    stub.error = error
    client = cast(SbxApi, stub)
    opened: list[object] = []

    def fake_open_sandbox_terminal(*args: object, **kwargs: object) -> TerminalWindow:
        opened.append((args, kwargs))
        return TerminalWindow(kind="windows_terminal")

    monkeypatch.setattr(module, "open_sandbox_terminal", fake_open_sandbox_terminal)
    with pytest.raises(CodeError) as caught:
        open_terminal_for(client, "demo", "agent")
    assert caught.value is error
    assert opened == []


def test_client_prefix_accepts_method_attribute_and_absence() -> None:
    class WithMethod:
        def prefix(self) -> list[str]:
            return ["sbx.exe"]

    class WithAttribute:
        prefix: ClassVar[list[str]] = ["sbx.exe"]

    class Without:
        pass

    assert client_prefix(WithMethod()) == ["sbx.exe"]
    assert client_prefix(WithAttribute()) == ["sbx.exe"]
    assert client_prefix(Without()) is None
    assert client_prefix(None) is None
