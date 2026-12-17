"""Ярлыки Windows (``platform/shortcuts.py``) на поддельном раннере (T-3.4.1).

PowerShell не запускается: раннер записывает аргументы и отдаёт заданный
результат. Проверяются кодировка скрипта, экранирование значений, ошибки и
выбор каталогов.
"""

from __future__ import annotations

import base64
import json
import sys
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, ProcessResult, ProcessRunner
from sbx_studio.platform.shortcuts import (
    MAX_SHORTCUT_FILENAME_LENGTH,
    create_shortcut,
    shortcut_filename,
    shortcut_locations,
)
from sbx_studio.shared.problems import CodeError


class FakeRunner:
    """Поддельный раннер: записывает вызовы и возвращает заданный результат."""

    def __init__(
        self,
        result: ProcessResult | None = None,
        *,
        error: Exception | None = None,
    ) -> None:
        self.calls: list[tuple[list[str], float | None]] = []
        self.result = result or ProcessResult(exit_code=0, stdout="", stderr="", duration_ms=1)
        self.error = error

    def run(self, args: list[str], *, timeout: float | None = None, **kwargs: Any) -> ProcessResult:
        del kwargs
        self.calls.append((list(args), timeout))
        if self.error is not None:
            raise self.error
        return self.result

    def as_runner(self) -> ProcessRunner:
        return cast(ProcessRunner, self)


def decoded_script(command: list[str]) -> str:
    index = command.index("-EncodedCommand")
    return base64.b64decode(command[index + 1]).decode("utf-16-le")


def test_create_shortcut_passes_script_via_encoded_command(tmp_path: Path) -> None:
    runner = FakeRunner()
    shortcut_path = tmp_path / "workspace" / "sbx-studio Demo.lnk"
    create_shortcut(
        target="C:/Program Files/sbx-studio/sbx-studio.exe",
        arguments=["--launch-profile=demo"],
        shortcut_path=shortcut_path,
        description="sbx-studio: Demo",
        working_dir="C:/Program Files/sbx-studio",
        runner=runner.as_runner(),
    )

    command, timeout = runner.calls[0]
    assert command[0] == "powershell.exe"
    assert "-EncodedCommand" in command
    assert timeout == TIMEOUT_NORMAL_S
    script = decoded_script(command)
    assert "WScript.Shell" in script
    assert "$shell.CreateShortcut(" in script
    assert f"$shortcut.TargetPath = '{'C:/Program Files/sbx-studio/sbx-studio.exe'}'" in script
    assert "$shortcut.Arguments = '--launch-profile=demo'" in script
    assert "$shortcut.Description = 'sbx-studio: Demo'" in script
    assert "$shortcut.WorkingDirectory = 'C:/Program Files/sbx-studio'" in script
    assert "$shortcut.Save()" in script


def test_create_shortcut_escapes_single_quotes_and_builds_arguments(tmp_path: Path) -> None:
    runner = FakeRunner()
    create_shortcut(
        target="C:/O'Brien/sbx.exe",
        arguments=["--launch-profile=demo", "два слова"],
        shortcut_path=tmp_path / "O'Brien's.lnk",
        description="it's a profile",
        runner=runner.as_runner(),
    )

    script = decoded_script(runner.calls[0][0])
    assert "'C:/O''Brien/sbx.exe'" in script
    assert "'it''s a profile'" in script
    assert "$shortcut.Arguments = '--launch-profile=demo \"два слова\"'" in script
    assert "WorkingDirectory" not in script


def test_create_shortcut_failure_reports_output_tail(tmp_path: Path) -> None:
    result = ProcessResult(
        exit_code=1, stdout="partial", stderr="Access denied: cannot save shortcut", duration_ms=5
    )
    runner = FakeRunner(result)
    with pytest.raises(CodeError) as raised:
        create_shortcut(
            target="C:/app.exe",
            arguments=[],
            shortcut_path=tmp_path / "x.lnk",
            description="x",
            runner=runner.as_runner(),
        )
    assert raised.value.body.code == "shortcut.create_failed"
    assert "Access denied" in raised.value.body.technical
    assert "partial" in raised.value.body.technical


def test_create_shortcut_spawn_error_becomes_code_error(tmp_path: Path) -> None:
    runner = FakeRunner(error=OSError("powershell not found"))
    with pytest.raises(CodeError) as raised:
        create_shortcut(
            target="C:/app.exe",
            arguments=[],
            shortcut_path=tmp_path / "x.lnk",
            description="x",
            runner=runner.as_runner(),
        )
    assert raised.value.body.code == "shortcut.create_failed"
    assert "powershell not found" in raised.value.body.technical


def test_create_shortcut_unsupported_on_other_platforms(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    runner = FakeRunner()
    with pytest.raises(CodeError) as raised:
        create_shortcut(
            target="/usr/bin/app",
            arguments=[],
            shortcut_path=tmp_path / "x.lnk",
            description="x",
            runner=runner.as_runner(),
        )
    assert raised.value.body.code == "shortcut.unsupported_platform"
    assert runner.calls == []


def test_shortcut_locations_reads_json_from_stdout() -> None:
    stdout = json.dumps(
        {"desktop": "C:/Users/user/Desktop", "programs": "C:/Start Menu/Programs"},
        ensure_ascii=False,
    )
    runner = FakeRunner(ProcessResult(exit_code=0, stdout=stdout, stderr="", duration_ms=1))
    locations = shortcut_locations(runner.as_runner())

    assert locations == {
        "desktop": Path("C:/Users/user/Desktop"),
        "programs": Path("C:/Start Menu/Programs"),
    }
    command, timeout = runner.calls[0]
    assert timeout == TIMEOUT_NORMAL_S
    script = decoded_script(command)
    assert "[Environment]::GetFolderPath('Desktop')" in script
    assert "[Environment]::GetFolderPath('Programs')" in script
    assert "ConvertTo-Json" in script


def test_shortcut_locations_failure_and_malformed_output() -> None:
    failed = FakeRunner(
        ProcessResult(exit_code=1, stdout="", stderr="PowerShell failed", duration_ms=1)
    )
    with pytest.raises(CodeError) as raised:
        shortcut_locations(failed.as_runner())
    assert raised.value.body.code == "shortcut.create_failed"
    assert "PowerShell failed" in raised.value.body.technical

    malformed = FakeRunner(ProcessResult(exit_code=0, stdout="not json", stderr="", duration_ms=1))
    with pytest.raises(CodeError) as wrong:
        shortcut_locations(malformed.as_runner())
    assert wrong.value.body.code == "shortcut.create_failed"

    empty = FakeRunner(
        ProcessResult(exit_code=0, stdout='{"desktop":"","programs":""}', stderr="", duration_ms=1)
    )
    with pytest.raises(CodeError) as blank:
        shortcut_locations(empty.as_runner())
    assert blank.value.body.code == "shortcut.create_failed"


def test_shortcut_locations_unsupported_on_other_platforms(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    with pytest.raises(CodeError) as raised:
        shortcut_locations(FakeRunner().as_runner())
    assert raised.value.body.code == "shortcut.unsupported_platform"


def test_shortcut_filename_sanitizes_and_truncates() -> None:
    assert shortcut_filename("Demo profile") == "sbx-studio Demo profile.lnk"
    assert shortcut_filename('a/b:c*d?e"f<g>h|i') == "sbx-studio a_b_c_d_e_f_g_h_i.lnk"
    assert shortcut_filename("tab\there\nline") == "sbx-studio tab_here_line.lnk"
    assert shortcut_filename("  spaced  ") == "sbx-studio spaced.lnk"

    long_name = shortcut_filename("x" * 300)
    assert len(long_name) == MAX_SHORTCUT_FILENAME_LENGTH
    assert long_name.endswith(".lnk")
    assert long_name.startswith("sbx-studio ")

    assert shortcut_filename("") == "sbx-studio.lnk"
