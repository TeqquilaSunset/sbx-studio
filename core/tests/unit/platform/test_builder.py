"""Тесты собственного сборщика buildx на поддельном docker (TD-14).

Подделка — python-сценарий на месте исполняемого файла: пишет аргументы
вызовов, отвечает по сценарию и печатает вывод в оба потока.
"""

from __future__ import annotations

import json
import os
import shlex
import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from sbx_studio.platform import builder as builder_module
from sbx_studio.platform.builder import (
    BOOTSTRAP_TIMEOUT_S,
    BUILDER_DRIVER,
    BUILDER_NAME,
    KIT_BUILD_TIMEOUT_S,
    MAX_OUTPUT_FRAGMENT,
    BuilderManager,
    BuilderState,
    parse_builder_inspect,
)
from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import MASK, SecretScrubber

FAKE_DOCKER_SCRIPT = r"""
import json
import sys
import time
from pathlib import Path

BASE = Path(__file__).resolve().parent
LOG = BASE / "calls.jsonl"
SCENARIO = BASE / "scenario.json"


def main() -> int:
    args = sys.argv[1:]
    with LOG.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps({"args": args}, ensure_ascii=False) + "\n")
    scenario = {}
    if SCENARIO.exists():
        scenario = json.loads(SCENARIO.read_text(encoding="utf-8"))
    if len(args) >= 2 and args[0] == "buildx":
        command = args[1]
        if command == "inspect":
            key = "bootstrap" if "--bootstrap" in args else "inspect"
        else:
            key = command
    else:
        key = "_unknown"
    action = scenario.get(key, scenario.get("default", {}))
    delay = action.get("delay")
    if delay:
        time.sleep(float(delay))
    if action.get("output"):
        for value in args:
            if value.startswith("type=oci,dest="):
                target = Path(value.split("dest=", 1)[1])
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(str(action["output"]).encode("utf-8"))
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
    return int(action.get("exit", 0))


if __name__ == "__main__":
    raise SystemExit(main())
"""

INSPECT_RUNNING = """Name:          sbx-studio
Driver:        docker-container
Last Activity: 2026-12-15 10:00:00 +0000 UTC
Nodes:
Name:                  sbx-studio0
Endpoint:              docker-container://buildx_buildkit_sbx-studio0
Status:                running
BuildKit Version:      v0.35.2
Platforms:             linux/amd64
"""

INSPECT_STOPPED = INSPECT_RUNNING.replace(
    "Status:                running", "Status:                stopped"
)
MISSING_BUILDER = {"exit": 1, "stderr": 'ERROR: no builder "sbx-studio" found\n'}
DAEMON_UNREACHABLE = {
    "exit": 1,
    "stderr": (
        "error during connect: open //./pipe/dockerDesktopLinuxEngine: "
        "The system cannot find the file specified.\n"
    ),
}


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


def _set_scenario(path: Path, scenario: dict[str, Any]) -> None:
    path.write_text(json.dumps(scenario, ensure_ascii=False), encoding="utf-8")


def _read_calls(path: Path) -> list[list[str]]:
    if not path.exists():
        return []
    lines = path.read_text(encoding="utf-8").splitlines()
    return [json.loads(line)["args"] for line in lines if line.strip()]


def _manager(
    tmp_path: Path,
    *,
    runner: ProcessRunner | None = None,
) -> tuple[BuilderManager, Path, Path]:
    launcher, calls, scenario = _install_fake_docker(tmp_path)
    manager = BuilderManager(executable=str(launcher), runner=runner)
    return manager, calls, scenario


def test_builder_env_points_to_app_builder() -> None:
    assert BUILDER_NAME == "sbx-studio"
    assert BUILDER_DRIVER == "docker-container"
    assert BuilderManager(executable="docker").builder_env() == {"BUILDX_BUILDER": "sbx-studio"}
    custom = BuilderManager(executable="docker", name="custom-builder")
    assert custom.builder_env() == {"BUILDX_BUILDER": "custom-builder"}


def test_parse_builder_inspect_reads_driver_and_status() -> None:
    assert parse_builder_inspect(INSPECT_RUNNING) == ("docker-container", True)
    assert parse_builder_inspect(INSPECT_STOPPED) == ("docker-container", False)
    assert parse_builder_inspect("Status: starting") == (None, False)


def test_builder_status_running(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    _set_scenario(scenario, {"inspect": {"exit": 0, "stdout": INSPECT_RUNNING}})

    state = manager.builder_status()

    assert state == BuilderState(
        name="sbx-studio",
        exists=True,
        running=True,
        driver="docker-container",
        error=None,
    )
    assert _read_calls(calls) == [["buildx", "inspect", "sbx-studio"]]


def test_builder_status_stopped(tmp_path: Path) -> None:
    manager, _, scenario = _manager(tmp_path)
    _set_scenario(scenario, {"inspect": {"exit": 0, "stdout": INSPECT_STOPPED}})

    state = manager.builder_status()

    assert state.exists is True
    assert state.running is False
    assert state.driver == "docker-container"
    assert state.error is None


def test_builder_status_missing_is_not_an_error(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    _set_scenario(scenario, {"inspect": MISSING_BUILDER})

    state = manager.builder_status()

    assert state.exists is False
    assert state.running is False
    assert state.driver is None
    assert state.error is None
    assert _read_calls(calls) == [["buildx", "inspect", "sbx-studio"]]


def test_builder_status_docker_missing(tmp_path: Path) -> None:
    manager = BuilderManager(executable=str(tmp_path / "no-such-docker"))

    state = manager.builder_status()

    assert state.exists is False
    assert state.running is False
    assert state.error is not None
    assert state.error.code == "builder.docker_missing"


def test_builder_status_daemon_unreachable(tmp_path: Path) -> None:
    manager, _, scenario = _manager(tmp_path)
    _set_scenario(scenario, {"inspect": DAEMON_UNREACHABLE})

    state = manager.builder_status()

    assert state.exists is False
    assert state.running is False
    assert state.error is not None
    assert state.error.code == "builder.daemon_unreachable"


def test_builder_status_unexpected_failure_is_not_unreachable(tmp_path: Path) -> None:
    """Нераспознанный сбой осмотра не выдаёт себя за недоступный демон."""
    manager, _, scenario = _manager(tmp_path)
    _set_scenario(scenario, {"inspect": {"exit": 1, "stderr": "something else entirely\n"}})

    state = manager.builder_status()

    assert state.error is not None
    assert state.error.code == "builder.inspect_failed"
    assert state.error.params == {"exitCode": 1}


def test_ensure_creates_and_bootstraps_with_output(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    _set_scenario(
        scenario,
        {
            "inspect": MISSING_BUILDER,
            "create": {"exit": 0, "stdout": "sbx-studio\n"},
            "bootstrap": {
                "exit": 0,
                "stdout": INSPECT_RUNNING,
                "stderr": "#1 [internal] booting buildkit\n#1 0.5s done\n",
            },
        },
    )
    seen: list[tuple[str, str]] = []

    def on_output(stream: str, line: str) -> None:
        seen.append((stream, line))

    state = manager.ensure(on_output=on_output)

    assert state.exists is True
    assert state.running is True
    assert state.driver == "docker-container"
    assert state.error is None
    assert _read_calls(calls) == [
        ["buildx", "inspect", "sbx-studio"],
        ["buildx", "create", "--name", "sbx-studio", "--driver", "docker-container"],
        ["buildx", "inspect", "sbx-studio", "--bootstrap"],
    ]
    assert ("stdout", "sbx-studio") in seen
    assert ("stderr", "#1 [internal] booting buildkit") in seen
    assert ("stderr", "#1 0.5s done") in seen


def test_ensure_running_is_idempotent(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    _set_scenario(scenario, {"inspect": {"exit": 0, "stdout": INSPECT_RUNNING}})

    state = manager.ensure()

    assert state.exists is True
    assert state.running is True
    assert state.error is None
    assert _read_calls(calls) == [["buildx", "inspect", "sbx-studio"]]


def test_ensure_stopped_bootstraps_without_create(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    _set_scenario(
        scenario,
        {
            "inspect": {"exit": 0, "stdout": INSPECT_STOPPED},
            "bootstrap": {"exit": 0, "stdout": INSPECT_RUNNING},
        },
    )

    state = manager.ensure()

    assert state.running is True
    assert _read_calls(calls) == [
        ["buildx", "inspect", "sbx-studio"],
        ["buildx", "inspect", "sbx-studio", "--bootstrap"],
    ]


def test_ensure_create_failure_returns_state_with_error(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    _set_scenario(
        scenario,
        {
            "inspect": MISSING_BUILDER,
            "create": {
                "exit": 1,
                "stderr": (
                    "error during connect: C:\\Users\\alice\\AppData\\Local\\Docker\\"
                    "dockerDesktopLinuxEngine: refused\n"
                ),
            },
        },
    )

    state = manager.ensure()

    assert state.exists is False
    assert state.running is False
    assert state.error is not None
    assert state.error.code == "builder.create_failed"
    assert state.error.params["exitCode"] == 1
    assert state.error.params["reason"] == "docker_desktop_channel"
    fragment = str(state.error.params["output"])
    assert len(fragment) <= MAX_OUTPUT_FRAGMENT
    assert "alice" not in fragment
    assert _read_calls(calls) == [
        ["buildx", "inspect", "sbx-studio"],
        ["buildx", "create", "--name", "sbx-studio", "--driver", "docker-container"],
    ]


@pytest.mark.parametrize(
    ("action", "expected_reason", "expected_exit"),
    [
        (
            {"exit": 1, "stderr": "error during connect: dockerDesktopLinuxEngine: refused\n"},
            "docker_desktop_channel",
            1,
        ),
        (
            {"exit": 125, "stderr": "failed to create sandbox: exit 125\n"},
            "hypervisor_or_registry",
            125,
        ),
        (
            {"exit": 502, "stderr": "proxyconnect tcp: dial tcp: connection refused\n"},
            "network_or_proxy",
            502,
        ),
    ],
)
def test_ensure_bootstrap_failures_classify_reason(
    tmp_path: Path,
    action: dict[str, Any],
    expected_reason: str,
    expected_exit: int,
) -> None:
    manager, calls, scenario = _manager(tmp_path)
    _set_scenario(
        scenario,
        {
            "inspect": MISSING_BUILDER,
            "create": {"exit": 0},
            "bootstrap": action,
        },
    )

    state = manager.ensure()

    assert state.exists is True
    assert state.running is False
    assert state.error is not None
    assert state.error.code == "builder.bootstrap_failed"
    assert state.error.params["exitCode"] == expected_exit
    assert state.error.params["reason"] == expected_reason
    assert str(state.error.params["output"])
    assert len(_read_calls(calls)) == 3


def test_ensure_bootstrap_timeout(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert BOOTSTRAP_TIMEOUT_S == 15 * 60.0
    manager, _, scenario = _manager(tmp_path)
    _set_scenario(
        scenario,
        {
            "inspect": MISSING_BUILDER,
            "create": {"exit": 0},
            "bootstrap": {"exit": 0, "delay": 5},
        },
    )
    monkeypatch.setattr(builder_module, "BOOTSTRAP_TIMEOUT_S", 0.3)

    state = manager.ensure()

    assert state.running is False
    assert state.error is not None
    assert state.error.code == "builder.bootstrap_failed"
    assert state.error.params["exitCode"] is None
    assert state.error.params["reason"] == "timeout"


def test_ensure_bootstrap_success_but_not_running(tmp_path: Path) -> None:
    manager, _, scenario = _manager(tmp_path)
    _set_scenario(
        scenario,
        {
            "inspect": MISSING_BUILDER,
            "create": {"exit": 0},
            "bootstrap": {"exit": 0, "stdout": INSPECT_STOPPED},
        },
    )

    state = manager.ensure()

    assert state.exists is True
    assert state.running is False
    assert state.error is not None
    assert state.error.code == "builder.bootstrap_failed"
    assert state.error.params["exitCode"] == 0
    assert state.error.params["reason"] == "not_running"


def test_ensure_fragment_is_scrubbed_and_limited(tmp_path: Path) -> None:
    secret = "sk-fragment-MARKER-0123456789abcdef"
    scrubber = SecretScrubber()
    assert scrubber.register(secret) is True
    manager, _, scenario = _manager(tmp_path, runner=ProcessRunner(scrubber=scrubber))
    _set_scenario(
        scenario,
        {
            "inspect": MISSING_BUILDER,
            "create": {
                "exit": 1,
                "stderr": ("x" * 500 + f" {secret} C:\\Users\\alice\\project\\file.txt\n"),
            },
        },
    )

    state = manager.ensure()

    assert state.error is not None
    fragment = str(state.error.params["output"])
    assert len(fragment) <= MAX_OUTPUT_FRAGMENT
    assert secret not in fragment
    assert MASK in fragment
    assert "alice" not in fragment


# --- сборка OCI-layout образа кита v3 (CH-25, T-3.1.10) ---------------------


def test_build_kit_oci_success_runs_builder_with_expected_arguments(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    kit = tmp_path / "kit"
    kit.mkdir()
    dest = tmp_path / "out" / "kit.tar"
    _set_scenario(
        scenario,
        {
            "inspect": {"exit": 0, "stdout": INSPECT_RUNNING},
            "build": {"exit": 0, "output": "oci-kit", "stdout": "#1 building kit\n"},
        },
    )
    seen: list[tuple[str, str]] = []

    def on_output(stream: str, line: str) -> None:
        seen.append((stream, line))

    result = manager.build_kit_oci(kit, "dotnet10-kit:1.0.0", dest, on_output=on_output)

    assert result == dest
    assert dest.read_bytes() == b"oci-kit"
    assert _read_calls(calls) == [
        ["buildx", "inspect", "sbx-studio"],
        [
            "buildx",
            "build",
            "--builder",
            "sbx-studio",
            str(kit),
            "-f",
            "kit.yaml",
            "-t",
            "dotnet10-kit:1.0.0",
            "--output",
            f"type=oci,dest={dest}",
        ],
    ]
    assert ("stdout", "#1 building kit") in seen
    assert KIT_BUILD_TIMEOUT_S > 0


def test_build_kit_oci_bootstraps_missing_builder_before_build(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    kit = tmp_path / "kit"
    kit.mkdir()
    dest = tmp_path / "kit.tar"
    _set_scenario(
        scenario,
        {
            "inspect": MISSING_BUILDER,
            "create": {"exit": 0},
            "bootstrap": {"exit": 0, "stdout": INSPECT_RUNNING},
            "build": {"exit": 0, "output": "oci-kit"},
        },
    )

    manager.build_kit_oci(kit, "dotnet10-kit:1.0.0", dest)

    recorded = _read_calls(calls)
    assert [call[:2] for call in recorded[:3]] == [
        ["buildx", "inspect"],
        ["buildx", "create"],
        ["buildx", "inspect"],
    ]
    assert recorded[3][:3] == ["buildx", "build", "--builder"]
    assert dest.read_bytes() == b"oci-kit"


def test_build_kit_oci_daemon_unreachable_on_ensure(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    dest = tmp_path / "kit.tar"
    _set_scenario(scenario, {"inspect": DAEMON_UNREACHABLE})

    with pytest.raises(CodeError) as caught:
        manager.build_kit_oci(tmp_path / "kit", "dotnet10-kit:1.0.0", dest)

    assert caught.value.body.code == "builder.daemon_unreachable"
    assert [call[1] for call in _read_calls(calls)] == ["inspect"]
    assert not dest.exists()


def test_build_kit_oci_docker_missing(tmp_path: Path) -> None:
    manager = BuilderManager(executable=str(tmp_path / "no-such-docker"))

    with pytest.raises(CodeError) as caught:
        manager.build_kit_oci(tmp_path / "kit", "dotnet10-kit:1.0.0", tmp_path / "kit.tar")

    assert caught.value.body.code == "builder.docker_missing"


def test_build_kit_oci_failure_classifies_scrubs_and_removes_partial(tmp_path: Path) -> None:
    secret = "sk-kit-build-MARKER-0123456789abcdef"
    scrubber = SecretScrubber()
    assert scrubber.register(secret) is True
    manager, calls, scenario = _manager(tmp_path, runner=ProcessRunner(scrubber=scrubber))
    dest = tmp_path / "kit.tar"
    _set_scenario(
        scenario,
        {
            "inspect": {"exit": 0, "stdout": INSPECT_RUNNING},
            "build": {
                "exit": 1,
                "output": "partial",
                "stderr": f"failed: token {secret} in C:\\Users\\alice\\kit\\x\n",
            },
        },
    )

    with pytest.raises(CodeError) as caught:
        manager.build_kit_oci(tmp_path / "kit", "dotnet10-kit:1.0.0", dest)

    body = caught.value.body
    assert body.code == "builder.build_failed"
    assert body.params["exitCode"] == 1
    assert body.params["reason"] == "unknown"
    fragment = str(body.params["output"])
    assert len(fragment) <= MAX_OUTPUT_FRAGMENT
    assert secret not in fragment
    assert MASK in fragment
    assert "alice" not in fragment
    assert secret not in body.technical
    assert "alice" not in body.technical
    assert not dest.exists()
    assert len(_read_calls(calls)) == 2


def test_build_kit_oci_daemon_unreachable_on_build(tmp_path: Path) -> None:
    manager, _calls, scenario = _manager(tmp_path)
    dest = tmp_path / "kit.tar"
    _set_scenario(
        scenario,
        {
            "inspect": {"exit": 0, "stdout": INSPECT_RUNNING},
            "build": {
                "exit": 1,
                "output": "partial",
                "stderr": (
                    "error during connect: open //./pipe/dockerDesktopLinuxEngine: "
                    "The system cannot find the file specified.\n"
                ),
            },
        },
    )

    with pytest.raises(CodeError) as caught:
        manager.build_kit_oci(tmp_path / "kit", "dotnet10-kit:1.0.0", dest)

    assert caught.value.body.code == "builder.daemon_unreachable"
    assert not dest.exists()


def test_build_kit_oci_missing_output_fails(tmp_path: Path) -> None:
    manager, _calls, scenario = _manager(tmp_path)
    dest = tmp_path / "kit.tar"
    _set_scenario(
        scenario,
        {
            "inspect": {"exit": 0, "stdout": INSPECT_RUNNING},
            "build": {"exit": 0, "stderr": "done without output\n"},
        },
    )

    with pytest.raises(CodeError) as caught:
        manager.build_kit_oci(tmp_path / "kit", "dotnet10-kit:1.0.0", dest)

    body = caught.value.body
    assert body.code == "builder.build_failed"
    assert body.params["exitCode"] == 0
    assert body.params["reason"] == "missing_output"
    assert not dest.exists()


def test_build_kit_oci_timeout_removes_output(tmp_path: Path) -> None:
    manager, _calls, scenario = _manager(tmp_path)
    dest = tmp_path / "kit.tar"
    _set_scenario(
        scenario,
        {
            "inspect": {"exit": 0, "stdout": INSPECT_RUNNING},
            "build": {"exit": 0, "output": "partial", "delay": 5},
        },
    )
    started = time.monotonic()

    with pytest.raises(CodeError) as caught:
        manager.build_kit_oci(tmp_path / "kit", "dotnet10-kit:1.0.0", dest, timeout=0.2)

    assert caught.value.body.code == "builder.build_failed"
    assert caught.value.body.params["reason"] == "timeout"
    assert time.monotonic() - started < 4.0
    assert not dest.exists()


def test_build_kit_oci_cancellation_kills_build_tree(tmp_path: Path) -> None:
    manager, _calls, scenario = _manager(tmp_path)
    dest = tmp_path / "kit.tar"
    _set_scenario(
        scenario,
        {
            "inspect": {"exit": 0, "stdout": INSPECT_RUNNING},
            "build": {"exit": 0, "output": "partial", "delay": 30},
        },
    )
    cancelled = threading.Event()
    timer = threading.Timer(0.2, cancelled.set)
    timer.start()
    started = time.monotonic()
    try:
        with pytest.raises(CodeError) as caught:
            manager.build_kit_oci(
                tmp_path / "kit",
                "dotnet10-kit:1.0.0",
                dest,
                is_cancelled=cancelled.is_set,
            )
    finally:
        timer.cancel()

    assert caught.value.body.code == "builder.build_failed"
    assert caught.value.body.params["reason"] == "cancelled"
    assert time.monotonic() - started < 10.0
    assert not dest.exists()


def test_build_kit_oci_already_cancelled_skips_build(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    dest = tmp_path / "kit.tar"
    _set_scenario(scenario, {"inspect": {"exit": 0, "stdout": INSPECT_RUNNING}})

    with pytest.raises(CodeError) as caught:
        manager.build_kit_oci(
            tmp_path / "kit",
            "dotnet10-kit:1.0.0",
            dest,
            is_cancelled=lambda: True,
        )

    assert caught.value.body.code == "builder.build_failed"
    assert caught.value.body.params["reason"] == "cancelled"
    assert [call[1] for call in _read_calls(calls)] == ["inspect"]
    assert not dest.exists()


def test_remove_success(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    _set_scenario(scenario, {"rm": {"exit": 0}})

    manager.remove()

    assert _read_calls(calls) == [["buildx", "rm", "sbx-studio"]]


def test_remove_missing_builder_is_not_an_error(tmp_path: Path) -> None:
    manager, calls, scenario = _manager(tmp_path)
    _set_scenario(scenario, {"rm": MISSING_BUILDER})

    manager.remove()

    assert _read_calls(calls) == [["buildx", "rm", "sbx-studio"]]


def test_remove_other_failure_raises_code_error(tmp_path: Path) -> None:
    manager, _, scenario = _manager(tmp_path)
    _set_scenario(scenario, {"rm": {"exit": 1, "stderr": "access denied\n"}})

    with pytest.raises(CodeError) as caught:
        manager.remove()

    assert caught.value.body.code == "builder.remove_failed"
    assert caught.value.body.params["exitCode"] == 1
