"""Команды истории сборщика buildx на поддельном docker (T-3.5.4)."""

from __future__ import annotations

import json
import os
import shlex
import sys
from pathlib import Path
from typing import Any

import pytest

from sbx_studio.platform.builder import BuilderManager
from sbx_studio.shared.problems import CodeError

FAKE_DOCKER_SCRIPT = r"""
import json
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent
LOG = BASE / "calls.jsonl"
SCENARIO = BASE / "scenario.json"

args = sys.argv[1:]
with LOG.open("a", encoding="utf-8") as handle:
    handle.write(json.dumps({"args": args}, ensure_ascii=False) + "\n")
if len(args) >= 3 and args[0] == "buildx" and args[1] == "history":
    key = args[2]
elif len(args) >= 2 and args[0] == "buildx":
    key = args[1]
else:
    key = "_unknown"
action = {}
if SCENARIO.exists():
    scenario = json.loads(SCENARIO.read_text(encoding="utf-8"))
    action = scenario.get(key, scenario.get("default", {}))
for name in ("stdout", "stderr"):
    text = action.get(name, "")
    if not text:
        continue
    stream = getattr(sys, name)
    buffer = getattr(stream, "buffer", None)
    data = text.encode("utf-8")
    if buffer is not None:
        buffer.write(data)
        buffer.flush()
    else:
        stream.write(text)
        stream.flush()
raise SystemExit(int(action.get("exit", 0)))
"""

REF = "a" * 24


def _install_fake_docker(tmp_path: Path) -> tuple[Path, Path, Path]:
    script = tmp_path / "fake_docker.py"
    script.write_text(FAKE_DOCKER_SCRIPT, encoding="utf-8")
    calls = tmp_path / "calls.jsonl"
    scenario = tmp_path / "scenario.json"
    if os.name == "nt":
        launcher = tmp_path / "fake-docker.cmd"
        launcher.write_text(
            f'@echo off\r\n"{sys.executable}" "{script}" %*\r\n',
            encoding="utf-8",
        )
    else:
        launcher = tmp_path / "fake-docker"
        launcher.write_text(
            f'#!/bin/sh\nexec {shlex.quote(sys.executable)} {shlex.quote(str(script))} "$@"\n',
            encoding="utf-8",
        )
        launcher.chmod(0o755)
    return launcher, calls, scenario


def _manager(tmp_path: Path) -> tuple[BuilderManager, Path, Path]:
    launcher, calls, scenario = _install_fake_docker(tmp_path)
    return BuilderManager(executable=str(launcher)), calls, scenario


def _set_scenario(path: Path, scenario: dict[str, Any]) -> None:
    path.write_text(json.dumps(scenario, ensure_ascii=False), encoding="utf-8")


def _read_calls(path: Path) -> list[list[str]]:
    if not path.exists():
        return []
    lines = path.read_text(encoding="utf-8").splitlines()
    return [json.loads(line)["args"] for line in lines if line.strip()]


def test_history_ls_parses_json_lines(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    # Живой формат: ref с префиксом сборщика `sbx-studio/sbx-studio0/<id>`.
    first = {"ref": REF, "name": "kit/kit.yaml", "status": "Completed"}
    second = {
        "ref": f"sbx-studio/sbx-studio0/{'b' * 24}",
        "name": "kit/kit.yaml",
        "status": "Error",
    }
    _set_scenario(
        scenario,
        {
            "ls": {
                "exit": 0,
                "stdout": json.dumps(first) + "\n" + json.dumps(second) + "\n",
            }
        },
    )

    result = manager.history_ls()

    assert result == [first, second]
    assert _read_calls(calls) == [
        ["buildx", "history", "ls", "--builder", "sbx-studio", "--format", "json"]
    ]


def test_history_inspect_logs_trace_export_and_rm_commands(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    export_path = tmp_path / f"{REF}.ddbuild"
    _set_scenario(
        scenario,
        {
            "inspect": {"exit": 0, "stdout": json.dumps({"Name": "kit/kit.yaml", "Ref": REF})},
            "logs": {"exit": 0, "stdout": "out line\n", "stderr": "log line\n"},
            "trace": {"exit": 0, "stdout": '{"resourceSpans": []}\n'},
            "export": {"exit": 0},
            "rm": {"exit": 0},
        },
    )

    inspected = manager.history_inspect(REF)
    logs = manager.history_logs(REF)
    trace = manager.history_trace(REF)
    manager.history_export(REF, export_path)
    manager.history_rm(REF)

    assert inspected == {"Name": "kit/kit.yaml", "Ref": REF}
    assert logs == "out line\nlog line"
    assert trace == '{"resourceSpans": []}'
    assert _read_calls(calls) == [
        ["buildx", "history", "inspect", "--builder", "sbx-studio", "--format", "json", REF],
        ["buildx", "history", "logs", "--builder", "sbx-studio", REF],
        ["buildx", "history", "trace", "--builder", "sbx-studio", REF],
        ["buildx", "history", "export", "--builder", "sbx-studio", "-o", str(export_path), REF],
        ["buildx", "history", "rm", "--builder", "sbx-studio", REF],
    ]


def test_history_errors_are_classified(tmp_path: Path) -> None:
    manager = BuilderManager(executable=str(tmp_path / "no-such-docker"))
    with pytest.raises(CodeError) as caught:
        manager.history_ls()
    assert caught.value.body.code == "builder.docker_missing"

    manager, _, scenario = _manager(tmp_path)
    _set_scenario(
        scenario,
        {
            "ls": {
                "exit": 1,
                "stderr": "error during connect: open //./pipe/dockerDesktopLinuxEngine\n",
            }
        },
    )
    with pytest.raises(CodeError) as caught:
        manager.history_ls()
    assert caught.value.body.code == "builder.daemon_unreachable"

    _set_scenario(scenario, {"ls": {"exit": 1, "stderr": "Cannot load builder sbx-studio\n"}})
    with pytest.raises(CodeError) as caught:
        manager.history_ls()
    assert caught.value.body.code == "builder.daemon_unreachable"

    _set_scenario(scenario, {"ls": {"exit": 0, "stdout": "not json\n"}})
    with pytest.raises(CodeError) as caught:
        manager.history_ls()
    assert caught.value.body.code == "builder.inspect_failed"
    assert caught.value.body.params == {"reason": "parse"}

    _set_scenario(scenario, {"rm": {"exit": 1, "stderr": 'lease "ref_abc": not found\n'}})
    with pytest.raises(CodeError) as caught:
        manager.history_rm(REF)
    assert caught.value.body.code == "builder.inspect_failed"
    assert caught.value.body.params == {"exitCode": 1, "reason": "not_found"}

    _set_scenario(scenario, {"inspect": {"exit": 1, "stderr": "something else\n"}})
    with pytest.raises(CodeError) as caught:
        manager.history_inspect(REF)
    assert caught.value.body.code == "builder.inspect_failed"
    assert caught.value.body.params == {"exitCode": 1}
