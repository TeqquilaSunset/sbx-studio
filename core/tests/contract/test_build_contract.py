"""Контрактные тесты команд сборки: настоящий ProcessRunner против fake_sbx.py."""

from __future__ import annotations

import sys
import threading
import time
from pathlib import Path

import pytest

from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.parsers import SbxError

REPO_ROOT = Path(__file__).resolve().parents[3]
FAKE_SCRIPT = REPO_ROOT / "tools" / "fake_sbx.py"


def _client(tmp_path: Path, **env: str) -> SbxClient:
    return SbxClient(
        runner=ProcessRunner(),
        executable=[sys.executable, str(FAKE_SCRIPT)],
        env_extra={"FAKE_SBX_FIXTURES": str(tmp_path), **env},
    )


def test_build_kit_streams_lines_and_returns_kit_tag(tmp_path: Path) -> None:
    lines: list[tuple[str, str]] = []
    client = _client(tmp_path)

    outcome = client.build_kit(
        "sbx-demo",
        str(tmp_path / "kit"),
        env_extra={"BUILDX_BUILDER": "sbx-studio"},
        on_output=lambda stream, line: lines.append((stream, line)),
    )

    assert outcome.kit_tag == "kit-abcdef012345"
    texts = [text for _, text in lines]
    assert any("KITS building" in text for text in texts)
    assert any("Created sandbox sbx-demo" in text for text in texts)


def test_run_checks_sends_script_and_parses_results(tmp_path: Path) -> None:
    client = _client(tmp_path)

    results = client.run_checks("sbx-demo", "#!/bin/bash\necho check-result a pass ok\n")

    assert [(item.id, item.status, item.detail) for item in results] == [
        ("opencode-version", "pass", "opencode v2.5.1"),
        ("dotnet-version", "pass", "10.0.405"),
        ("group.github", "skip", "no probe"),
    ]


def test_stop_remove_and_template_commands(tmp_path: Path) -> None:
    client = _client(tmp_path)

    client.stop_sandbox("sbx-demo")
    client.remove_sandbox("sbx-demo")
    reference = client.template_save("sbx-demo", "demo:1.0.0")
    assert reference == "docker.io/library/demo:1.0.0"
    reference_with_output = client.template_save(
        "sbx-demo", "demo:1.0.0", output=str(tmp_path / "demo.tar")
    )
    assert reference_with_output == "docker.io/library/demo:1.0.0"
    client.template_load(str(tmp_path / "demo.tar"))


def test_build_kit_failure_is_command_failed(tmp_path: Path) -> None:
    client = _client(tmp_path, FAKE_SBX_SCENARIO="exit-125")

    with pytest.raises(SbxError) as exc:
        client.build_kit("sbx-demo", str(tmp_path / "kit"))

    assert exc.value.body.code == "sbx.command_failed"
    assert exc.value.body.params["exitCode"] == 125
    assert exc.value.exit_code == 125


def test_build_kit_cancel_stops_process(tmp_path: Path) -> None:
    client = _client(tmp_path, FAKE_SBX_DELAY_MS="3000")
    cancel = threading.Event()
    errors: list[SbxError] = []

    def call() -> None:
        try:
            client.build_kit("sbx-demo", str(tmp_path / "kit"), cancel=cancel)
        except SbxError as error:
            errors.append(error)

    thread = threading.Thread(target=call)
    thread.start()
    time.sleep(0.15)
    cancel.set()
    thread.join(timeout=10.0)

    assert not thread.is_alive()
    assert len(errors) == 1
    assert errors[0].body.code == "sbx.cancelled"
