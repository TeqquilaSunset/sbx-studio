"""Контрактные тесты адаптера (NFR-MAINT-03, NFR-MAINT-01).

Настоящий ProcessRunner запускает поддельный sbx (tools/fake_sbx.py, TD-11):
ни один тест не обращается к sbx из PATH (проверка CH-11). Ответы — из
fixtures/sbx/ и из вариантов, подготовленных в тесте: обрезанный ответ,
расширенные поля, мусор вместо JSON, код выхода 125.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.sbx.client import SbxClient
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
    assert log.allowed == [] and log.blocked == []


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


def test_command_output_streams_line_by_line() -> None:
    lines: list[tuple[str, str]] = []
    client = _repo_client()

    version = client.version(on_output=lambda stream, text: lines.append((stream, text)))

    assert version.client.version == "v0.56.0"
    assert ("stdout", "{") in lines  # первая строка JSON дошла потоком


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
