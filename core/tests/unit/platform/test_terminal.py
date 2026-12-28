"""Окно внешнего терминала (``platform/terminal.py``): команды запуска для Windows.

``Popen`` подменяется записывающей заглушкой — окна в тестах не открываются.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

from sbx_studio.platform import terminal as module
from sbx_studio.platform.terminal import TerminalError, open_terminal

windows_only = pytest.mark.skipif(
    sys.platform != "win32", reason="флаги создания окна — только Windows"
)


@pytest.fixture
def spawns(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, object]]:
    """Собирает аргументы каждого запуска ``Popen``."""
    calls: list[dict[str, object]] = []

    def fake_popen(args: object, **kwargs: object) -> None:
        calls.append({"args": args, **kwargs})

    monkeypatch.setattr(subprocess, "Popen", fake_popen)
    return calls


def test_empty_command_rejected(spawns: list[dict[str, object]]) -> None:
    with pytest.raises(TerminalError, match="empty"):
        open_terminal([], title="t")
    assert spawns == []


@windows_only
def test_windows_terminal_opens_new_window(
    monkeypatch: pytest.MonkeyPatch, spawns: list[dict[str, object]], tmp_path: Path
) -> None:
    monkeypatch.setattr(module, "find_windows_terminal", lambda: "C:/Tools/wt.exe")
    window = open_terminal(
        ["sbx.exe", "run", "--name", "demo"], title="sbx-studio: demo", cwd=tmp_path
    )
    assert window.kind == "windows_terminal"
    assert spawns[0]["args"] == [
        "C:/Tools/wt.exe",
        "-w",
        "new",
        "new-tab",
        "--title",
        "sbx-studio: demo",
        "sbx.exe",
        "run",
        "--name",
        "demo",
    ]
    assert spawns[0]["cwd"] == tmp_path
    assert spawns[0]["stdin"] == subprocess.DEVNULL
    assert spawns[0]["creationflags"] == subprocess.CREATE_NO_WINDOW
    assert spawns[0]["close_fds"] is True


@windows_only
def test_console_fallback_keeps_window_after_command(
    monkeypatch: pytest.MonkeyPatch, spawns: list[dict[str, object]]
) -> None:
    monkeypatch.setattr(module, "find_windows_terminal", lambda: None)
    monkeypatch.setenv("COMSPEC", "C:/Windows/system32/cmd.exe")
    window = open_terminal(
        ["C:/dir with space/sbx.exe", "exec", "-it", "demo", "bash"], title="sbx-studio: demo"
    )
    assert window.kind == "console"
    # Заголовок без кавычек и без спецсимволов: cmd.exe понимает его как есть.
    assert spawns[0]["args"] == (
        "C:/Windows/system32/cmd.exe /k title sbx-studio: demo "
        '& "C:/dir with space/sbx.exe" exec -it demo bash'
    )
    assert spawns[0]["creationflags"] == subprocess.CREATE_NEW_CONSOLE
    assert spawns[0]["stdin"] == subprocess.DEVNULL


@windows_only
def test_console_fallback_escapes_title_for_cmd(
    monkeypatch: pytest.MonkeyPatch, spawns: list[dict[str, object]]
) -> None:
    """Кавычки, %, ^ и & в имени не ломают команду и не подставляются cmd.exe."""
    monkeypatch.setattr(module, "find_windows_terminal", lambda: None)
    monkeypatch.setenv("COMSPEC", "C:/Windows/system32/cmd.exe")
    title = 'sbx-studio: a"b%c^d&e'
    open_terminal(["sbx.exe", "run"], title=title)
    assert spawns[0]["args"] == (
        'C:/Windows/system32/cmd.exe /k title sbx-studio: a^"b^%c^^d^&e & sbx.exe run'
    )
    # Экранированный заголовок cmd.exe разворачивает в исходный текст.
    assert module._escape_cmd_title(title) == 'sbx-studio: a^"b^%c^^d^&e'


@windows_only
def test_console_fallback_limits_title_length(
    monkeypatch: pytest.MonkeyPatch, spawns: list[dict[str, object]]
) -> None:
    monkeypatch.setattr(module, "find_windows_terminal", lambda: None)
    open_terminal(["sbx.exe", "run"], title="x" * 500)
    args = spawns[0]["args"]
    assert isinstance(args, str)
    title_part = args.split("title ", 1)[1].split(" & ", 1)[0]
    assert len(title_part) == module._TITLE_MAX
    assert title_part.endswith("…")


@windows_only
def test_missing_cwd_is_not_passed(
    monkeypatch: pytest.MonkeyPatch, spawns: list[dict[str, object]], tmp_path: Path
) -> None:
    monkeypatch.setattr(module, "find_windows_terminal", lambda: None)
    open_terminal(["sbx.exe", "run"], title="t", cwd=tmp_path / "no-such-dir")
    assert spawns[0]["cwd"] is None


@windows_only
def test_os_error_becomes_terminal_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(module, "find_windows_terminal", lambda: "wt.exe")

    def failing_popen(args: object, **kwargs: object) -> None:
        raise OSError("not found")

    monkeypatch.setattr(subprocess, "Popen", failing_popen)
    with pytest.raises(TerminalError, match="could not open terminal window"):
        open_terminal(["sbx.exe", "run"], title="t")
