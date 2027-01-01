"""Контрактные тесты адаптера (NFR-MAINT-03, NFR-MAINT-01, NFR-PRV-02).

Настоящий ProcessRunner запускает поддельный sbx (tools/fake_sbx.py, TD-11):
ни один тест не обращается к sbx из PATH (проверка CH-11). Ответы — из
fixtures/sbx/ и из вариантов, подготовленных в тесте: обрезанный ответ,
расширенные поля, мусор вместо JSON, код выхода 125.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands import build as build_commands
from sbx_studio.sbx.parsers import SbxError

REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"
FAKE_SCRIPT = REPO_ROOT / "tools" / "fake_sbx.py"


def _client(tmp_path: Path, **env: str) -> SbxClient:
    runner = ProcessRunner()
    env_extra = {"FAKE_SBX_FIXTURES": str(tmp_path), **env}
    return SbxClient(
        runner=runner,
        executable=[sys.executable, str(FAKE_SCRIPT)],
        env_extra=env_extra,
    )


def _record(directory: Path, name: str, args: list[str], **overrides: object) -> None:
    document: dict[str, object] = {
        "tool": "sbx",
        "version": "v0.56.0",
        "args": args,
        "exitCode": 0,
        "durationMs": 100,
        "stdout": "{}",
        "stderr": "",
        "recordedAt": "2026-12-14T16:00:00Z",
        "redactions": [],
    }
    document.update(overrides)
    (directory / name).write_text(
        json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )


def _repo_client() -> SbxClient:
    """Клиент против записей репозитория: fixtures/sbx/ — контракт адаптера."""
    runner = ProcessRunner()
    return SbxClient(
        runner=runner,
        executable=[sys.executable, str(FAKE_SCRIPT)],
        env_extra={"FAKE_SBX_FIXTURES": str(FIXTURES)},
    )


# --- команды ранних экранов на записях репозитория --------------------------


def test_version_from_record() -> None:
    version = _repo_client().version()

    assert version.client.version == "v0.56.0"
    assert version.server.version == "v0.56.0"
    assert version.server.state == "running"
    assert version.server.api_version == "0.61.0"


def test_list_sandboxes_from_record() -> None:
    sandboxes = _repo_client().list_sandboxes()

    assert [sandbox.name for sandbox in sandboxes] == ["dotnet10", "sbx-kit-builder"]
    assert sandboxes[0].status == "stopped"
    assert sandboxes[0].mounts  # пути хоста в записи очищены, но структура сохранена
    assert sandboxes[1].cpus == 4
    assert sandboxes[1].memory == "8192m"
    assert sandboxes[1].memory_mib == 8192


def test_inspect_from_record() -> None:
    info = _repo_client().inspect("dotnet10")

    assert info.name == "dotnet10"
    assert info.state
    assert info.created_at.startswith("2026-")
    assert isinstance(info.host_mounts, list)


def test_list_templates_filters_service_images() -> None:
    templates = _repo_client().list_templates()

    repositories = [template.repository for template in templates]
    assert repositories  # записи есть
    assert not any(repo.endswith("sandbox-kit-assembled") for repo in repositories)
    assert not any(repo.endswith("sbx-kit-src") for repo in repositories)
    assert all(template.digest.startswith("sha256:") for template in templates)


def test_policy_list_and_log_from_records() -> None:
    client = _repo_client()

    rules = client.policy_list()
    log = client.policy_log(limit=20)

    assert any(rule.resource_type == "filesystem:read" for rule in rules.rules)
    assert log.allowed and log.blocked
    assert any(item.host == "example.com:443" for item in log.blocked)


def test_secrets_and_diagnose_from_records() -> None:
    client = _repo_client()

    secrets = client.list_secrets()
    report = client.diagnose()

    assert secrets.secrets[0].secret == "(stored)"
    assert report.summary.passed >= 0
    assert any(check.id == "daemon" for check in report.checks)


def test_ports_and_builder_status_from_records() -> None:
    client = _repo_client()

    ports = client.list_ports("dotnet10")
    status = client.kit_builder_status()

    assert ports[0].host_ip == "127.0.0.1"
    assert ports[0].inactive is True
    assert status.builder_name == "sbx-kit-builder"
    assert status.state == "stopped"


def test_kit_validate_reports_error_record() -> None:
    result = _repo_client().kit_validate("./definitely-missing-kit", offline=True)

    assert result.passed is False
    assert "does not exist" in result.raw


def test_json_read_streams_only_stderr_to_the_journal(tmp_path: Path) -> None:
    """Команда чтения: стандартный вывод - JSON для разбора, в журнал идут только строки ошибок."""
    _record(
        tmp_path,
        "version.json",
        ["version", "--json"],
        stdout='{"client": {"version": "v0.56.0"}, "server": {"state": "running"}}',
        stderr="warning: something to mention\n",
    )
    lines: list[tuple[str, str]] = []

    version = _client(tmp_path).version(on_output=lambda stream, text: lines.append((stream, text)))

    assert version.client.version == "v0.56.0"
    assert ("stderr", "warning: something to mention") in lines
    assert all(stream != "stdout" for stream, _ in lines)


def test_plain_command_streams_stdout_line_by_line(tmp_path: Path) -> None:
    """Команда изменения: строки стандартного вывода идут в журнал операции как прежде."""
    _record(tmp_path, "stop-demo.json", ["stop", "demo"], stdout="Stopped sandbox demo\n")
    lines: list[tuple[str, str]] = []

    _client(tmp_path).stop_sandbox(
        "demo", on_output=lambda stream, text: lines.append((stream, text))
    )

    assert ("stdout", "Stopped sandbox demo") in lines


def test_template_save_timeout_through_real_runner_names_limit_and_hint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Висящий template save: sbx.timeout с пределом в секундах и подсказкой (T-3.13.23)."""
    monkeypatch.setattr(build_commands, "TIMEOUT_LONG_S", 0.2)
    client = _client(tmp_path, FAKE_SBX_SCENARIO="timeout")

    with pytest.raises(SbxError) as excinfo:
        client.template_save("sbx-demo", "demo:1.0.0")

    body = excinfo.value.body
    assert body.code == "sbx.timeout"
    assert body.params == {
        "args": ["template", "save", "sbx-demo", "demo:1.0.0"],
        "timeoutSeconds": 0.2,
    }
    assert body.hints == ["cli.sbx_timeout.action", "build.template_save_timeout"]


# --- варианты исходов (NFR-REL-05) ------------------------------------------


def test_truncated_answer_raises_parse_failed(tmp_path: Path) -> None:
    _record(
        tmp_path,
        "version.json",
        ["version", "--json"],
        stdout='{"client": {"version": "v0.56.0", "revi',
    )

    with pytest.raises(SbxError) as excinfo:
        _client(tmp_path).version()

    assert excinfo.value.body.code == "sbx.parse_failed"
    assert '"revi' in excinfo.value.raw


def test_extended_answer_is_parsed_tolerantly(tmp_path: Path) -> None:
    _record(
        tmp_path,
        "version.json",
        ["version", "--json"],
        stdout=json.dumps(
            {
                "client": {"version": "v0.57.0", "brand_new_field": True},
                "server": {"state": "running", "future": [1, 2, 3]},
                "top_level_extra": "ignored",
            }
        ),
    )

    version = _client(tmp_path).version()

    assert version.client.version == "v0.57.0"
    assert version.server.state == "running"


def test_missing_fields_get_defaults(tmp_path: Path) -> None:
    _record(tmp_path, "version.json", ["version", "--json"], stdout="{}")

    version = _client(tmp_path).version()

    assert version.client.version == ""
    assert version.server.state == "unknown"


def test_garbage_instead_of_json_raises_with_raw(tmp_path: Path) -> None:
    _record(tmp_path, "version.json", ["version", "--json"], stdout="not a json at all")

    with pytest.raises(SbxError) as excinfo:
        _client(tmp_path).version()

    assert excinfo.value.body.code == "sbx.parse_failed"
    assert "not a json at all" in excinfo.value.raw


def test_exit_code_125_raises_command_failed(tmp_path: Path) -> None:
    _record(
        tmp_path,
        "version.json",
        ["version", "--json"],
        exitCode=125,
        stdout="",
        stderr="error: daemon unavailable (exit 125)",
    )

    with pytest.raises(SbxError) as excinfo:
        _client(tmp_path).version()

    assert excinfo.value.body.code == "sbx.command_failed"
    assert excinfo.value.body.params["exitCode"] == 125
    assert excinfo.value.exit_code == 125
    assert "daemon unavailable" in excinfo.value.raw


def test_scenario_exit_125_through_environment(tmp_path: Path) -> None:
    _record(tmp_path, "version.json", ["version", "--json"])

    client = _client(tmp_path, FAKE_SBX_SCENARIO="exit-125")

    with pytest.raises(SbxError) as excinfo:
        client.list_sandboxes()

    assert excinfo.value.exit_code == 125


# --- отмена идущей команды (P6) ----------------------------------------------


def test_cancel_active_stops_running_kit_validate(tmp_path: Path) -> None:
    """P6: идущая команда отменяется cancel_active; отмена не даёт вердикта «не пройдено»."""
    _record(tmp_path, "kit-validate.json", ["kit", "validate", "./kit"])
    client = _client(tmp_path, FAKE_SBX_SCENARIO="timeout")  # подделка ждёт отмены
    outcomes: list[Any] = []

    def call() -> None:
        outcomes.append(client.kit_validate("./kit"))

    thread = threading.Thread(target=call)
    thread.start()

    cancelled = 0
    deadline = time.monotonic() + 30.0
    while time.monotonic() < deadline:
        cancelled = client.cancel_active()
        if cancelled > 0:
            break
        time.sleep(0.05)
    thread.join(timeout=30.0)

    assert cancelled == 1
    kit_result = outcomes[0]
    assert kit_result.cancelled is True
    assert kit_result.passed is False
    assert not thread.is_alive()


def test_cancel_active_without_running_commands_is_zero(tmp_path: Path) -> None:
    _record(tmp_path, "version.json", ["version", "--json"])
    client = _client(tmp_path)

    client.version()

    assert client.cancel_active() == 0


def test_cancel_active_stops_running_command_and_raises_cancelled(tmp_path: Path) -> None:
    """Отмена обычной команды (не kit validate) доходит как sbx.cancelled."""
    _record(tmp_path, "diagnose.json", ["diagnose", "--json"])
    client = _client(tmp_path, FAKE_SBX_SCENARIO="timeout")
    errors: list[Exception] = []

    def call() -> None:
        try:
            client.diagnose()
        except Exception as exc:  # проверяем именно код ошибки
            errors.append(exc)

    thread = threading.Thread(target=call)
    thread.start()
    deadline = time.monotonic() + 30.0
    while time.monotonic() < deadline:
        if client.cancel_active() > 0:
            break
        time.sleep(0.05)
    thread.join(timeout=30.0)

    assert len(errors) == 1
    assert isinstance(errors[0], SbxError)
    assert errors[0].body.code == "sbx.cancelled"


# --- исполняемая подделка: варианты исходов и exitCode null (P8) -------------


def _run_fake_tool(
    directory: Path, args: list[str], **env_vars: str
) -> subprocess.CompletedProcess[bytes]:
    env = {**os.environ, "FAKE_SBX_FIXTURES": str(directory)}
    env.update(env_vars)
    return subprocess.run(  # фиксированный интерпретатор и сценарий
        [sys.executable, str(FAKE_SCRIPT), *args],
        capture_output=True,
        env=env,
        timeout=30,
        check=False,
    )


def test_fake_tool_base_record_not_shadowed_by_variant(tmp_path: Path) -> None:
    """P8: вариант ls--exit125.json (сортируется раньше) не затмевает базовый ответ."""
    _record(tmp_path, "ls.json", ["ls", "--format", "json"], stdout='["base"]')
    _record(
        tmp_path,
        "ls--exit125.json",
        ["ls", "--format", "json"],
        exitCode=125,
        stdout="",
        stderr="boom",
    )

    result = _run_fake_tool(tmp_path, ["ls", "--format", "json"])

    assert result.returncode == 0
    assert b'["base"]' in result.stdout


def test_fake_tool_variant_is_selected_explicitly(tmp_path: Path) -> None:
    _record(tmp_path, "ls.json", ["ls", "--format", "json"], stdout='["base"]')
    _record(
        tmp_path,
        "ls--exit125.json",
        ["ls", "--format", "json"],
        exitCode=125,
        stdout="",
        stderr="boom",
    )

    result = _run_fake_tool(tmp_path, ["ls", "--format", "json"], FAKE_SBX_VARIANT="exit125")

    assert result.returncode == 125
    assert b"boom" in result.stderr


def test_fake_tool_exit_code_null_is_an_error_like_fakesbx(tmp_path: Path) -> None:
    """P8: exitCode null из записи — ошибка вызова, а не код 0 (как FakeSbx)."""
    _record(
        tmp_path,
        "ls.json",
        ["ls", "--format", "json"],
        exitCode=None,
        stdout="",
        stderr="interrupted",
    )

    result = _run_fake_tool(tmp_path, ["ls", "--format", "json"])

    assert result.returncode != 0
    assert b"interrupted" in result.stderr


# --- команды песочниц через настоящий бегунок (T-2.5.3/5/7/11) ---------------


def test_create_sandbox_from_template_through_real_runner(tmp_path: Path) -> None:
    """Шаблонная форма ``create --name … --template … --pull never`` разбирается подделкой."""
    _record(
        tmp_path,
        "create-demo.json",
        [
            "create",
            "--name",
            "demo",
            "--template",
            "docker.io/library/demo:1.0.0",
            "--pull",
            "never",
            "shell",
        ],
    )
    _record(
        tmp_path,
        "inspect-demo.json",
        ["inspect", "demo", "--format", "json"],
        stdout=json.dumps({"name": "demo", "agent": "shell", "state": "running"}),
    )

    info = _client(tmp_path).create_sandbox("demo", template="docker.io/library/demo:1.0.0")

    assert info.name == "demo"
    assert info.state == "running"
    assert info.agent == "shell"


def test_start_sandbox_runs_detached_through_real_runner(tmp_path: Path) -> None:
    """Запуск остановленной песочницы: ``run --name … --detach``."""
    _record(tmp_path, "run-demo.json", ["run", "--name", "demo", "--detach"], stdout="")
    lines: list[tuple[str, str]] = []

    _client(tmp_path).start_sandbox(
        "demo", on_output=lambda stream, text: lines.append((stream, text))
    )

    assert ("stdout", "Started sandbox demo") in lines


def test_publish_and_unpublish_port_through_real_runner(tmp_path: Path) -> None:
    payload = json.dumps(
        [
            {
                "host_ip": "127.0.0.1",
                "host_port": 14096,
                "sandbox_port": 4096,
                "protocol": "tcp4",
                "inactive": False,
            }
        ]
    )
    _record(
        tmp_path,
        "port-publish.json",
        ["port", "publish", "demo", "127.0.0.1:14096:4096/tcp", "--json"],
        stdout=payload,
    )
    _record(
        tmp_path,
        "port-unpublish.json",
        ["port", "unpublish", "demo", "127.0.0.1:14096:4096", "--json"],
        stdout=payload,
    )
    client = _client(tmp_path)

    published = client.publish_port("demo", "127.0.0.1:14096:4096/tcp")
    unpublished = client.unpublish_port("demo", "127.0.0.1:14096:4096")

    assert published[0].host_ip == "127.0.0.1"
    assert published[0].host_port == 14096
    assert published[0].sandbox_port == 4096
    assert unpublished[0].host_port == 14096
