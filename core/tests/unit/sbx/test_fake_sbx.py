"""FakeSbx в памяти (TD-11): записи, задержка, сценарии сбоев, потоковые журналы."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import FAKE_STDERR_BUILD_FAILED, SbxError

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def _store() -> RecordStore:
    return RecordStore(FIXTURES)


def test_fake_answers_from_records_like_client() -> None:
    fake: FakeSbx = FakeSbx(_store())

    version = fake.version()
    sandboxes = fake.list_sandboxes()
    status = fake.kit_builder_status()
    validate = fake.kit_validate("./definitely-missing-kit", offline=True)

    assert version.client.version == "v0.56.0"
    assert version.server.state == "running"
    assert [sandbox.name for sandbox in sandboxes] == ["dotnet10", "sbx-kit-builder"]
    assert status.builder_name == "sbx-kit-builder"
    assert validate.passed is False  # запись с ошибкой: путь не существует


def test_fake_raises_for_unknown_args() -> None:
    fake = FakeSbx(_store())

    with pytest.raises(SbxError) as excinfo:
        fake.list_ports("no-such-sandbox")  # запись port-ls.json снята с другой песочницей

    assert excinfo.value.body.code == "sbx.demo_no_record"
    assert excinfo.value.body.params["args"] == [
        "port",
        "ls",
        "no-such-sandbox",
        "--format",
        "json",
    ]


def test_fake_scenario_exit_125() -> None:
    fake = FakeSbx(_store(), scenario="exit-125")

    with pytest.raises(SbxError) as excinfo:
        fake.list_sandboxes()

    assert excinfo.value.body.code == "sbx.command_failed"
    assert excinfo.value.body.params["exitCode"] == 125
    assert excinfo.value.exit_code == 125


def test_fake_scenario_fail_build_hits_only_kit_validate() -> None:
    """P10: неудавшаяся сборка — вердикт «не пройдено», как у настоящего клиента."""
    fake = FakeSbx(_store(), scenario="fail-build")

    result = fake.kit_validate("./kit")
    assert result.passed is False
    assert result.cancelled is False
    assert FAKE_STDERR_BUILD_FAILED in result.raw

    version = fake.version()  # остальные команды работают
    assert version.client.version == "v0.56.0"


def test_fake_scenario_timeout_raises_sbx_timeout() -> None:
    fake = FakeSbx(_store(), scenario="timeout")

    with pytest.raises(SbxError) as excinfo:
        fake.diagnose()

    assert excinfo.value.body.code == "sbx.timeout"


def test_fake_unknown_scenario_is_rejected() -> None:
    with pytest.raises(ValueError):
        FakeSbx(_store(), scenario="nonsense")


def test_fake_delay_waits_between_calls() -> None:
    sleeps: list[float] = []
    fake = FakeSbx(_store(), delay_ms=250, sleep=sleeps.append, clock=lambda: 0.0)

    fake.version()

    assert sleeps == [0.25]


def test_fake_streams_lines_with_recorded_timestamps() -> None:
    lines: list[str] = []
    fake = FakeSbx(_store(), stream_lines=3, sleep=lambda _seconds: None)

    version = fake.version(on_output=lambda _stream, text: lines.append(text))

    assert version.client.version == "v0.56.0"
    assert len(lines) == 3
    assert lines[0] == "[2026-12-14T16:01:29Z] build step 1/3"
    assert lines[2].endswith("build step 3/3")


def test_fake_stream_scenario_defaults_to_ten_lines() -> None:
    lines: list[str] = []
    fake = FakeSbx(_store(), scenario="stream", sleep=lambda _seconds: None)

    fake.list_sandboxes(on_output=lambda _stream, text: lines.append(text))

    assert len(lines) == 10


def test_fake_record_with_nonzero_exit_raises(tmp_path: Path) -> None:
    """Команда с ненулевым кодом выхода в записи — ошибка вызова."""
    (tmp_path / "diagnose.json").write_text(
        json.dumps(
            {
                "tool": "sbx",
                "version": "v0.56.0",
                "args": ["diagnose", "--json"],
                "exitCode": 2,
                "durationMs": 100,
                "stdout": "",
                "stderr": "boom",
                "recordedAt": "2026-12-14T16:00:00Z",
                "redactions": [],
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
        newline="\n",
    )
    fake = FakeSbx(RecordStore(tmp_path))

    with pytest.raises(SbxError) as excinfo:
        fake.diagnose()

    assert excinfo.value.body.code == "sbx.command_failed"
    assert excinfo.value.exit_code == 2


def test_fake_kit_validate_returns_verdict_not_error() -> None:
    """kit validate: ненулевой код выхода — это вердикт, как у настоящего клиента."""
    fake = FakeSbx(_store())

    result = fake.kit_validate("./definitely-missing-kit", offline=True)

    assert result.passed is False
    assert "does not exist" in result.raw


def test_fake_cancel_active_is_noop() -> None:
    """Идущих процессов у подделки нет: cancel_active возвращает 0 (P6, SbxApi)."""
    fake: FakeSbx = FakeSbx(_store())

    assert fake.cancel_active() == 0
