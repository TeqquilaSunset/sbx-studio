"""Команды диагностики адаптера: подделка на записях и разбор текста статуса."""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.sbx.commands.diagnostics import (
    daemon_logs_args,
    daemon_logs_follow_args,
    daemon_status_args,
    parse_daemon_status,
    parse_settings_list,
    settings_list_args,
    split_log_lines,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def _fake() -> FakeSbx:
    return FakeSbx(RecordStore(FIXTURES))


def test_arg_builders_are_stable() -> None:
    """Аргументы команд — контракт с записями fixtures/sbx: не менять молча."""
    assert settings_list_args() == ["settings", "ls", "--json"]
    assert daemon_status_args() == ["daemon", "status"]
    assert daemon_logs_args(7) == ["daemon", "logs", "-n", "7"]
    assert daemon_logs_follow_args() == ["daemon", "logs", "--follow"]


def test_settings_list_reads_record() -> None:
    entries = _fake().settings_list()
    assert len(entries) >= 60
    telemetry = next(entry for entry in entries if entry.key == "telemetry.disabled")
    assert telemetry.value is True
    assert telemetry.source == "override"


def test_daemon_status_parses_record() -> None:
    status = _fake().daemon_status()
    assert status.parsed is True
    assert status.state == "running"
    assert status.socket is not None and "pipe" in status.socket
    assert status.logs_path is not None and status.logs_path.endswith("daemon.log")


def test_daemon_status_unrecognized_text_stays_raw() -> None:
    status = parse_daemon_status("command failed: something went wrong")
    assert status.parsed is False
    assert status.state == "unknown"
    assert status.raw == "command failed: something went wrong"


def test_daemon_status_partial_parse() -> None:
    partial = parse_daemon_status("Status:  ● stopped\n")
    assert partial.parsed is True
    assert partial.state == "stopped"


def test_daemon_logs_tail_reads_record() -> None:
    lines = _fake().daemon_logs(20)
    assert len(lines) == 20
    assert all(isinstance(line, str) and line for line in lines)


def test_daemon_logs_tail_any_limit_finds_record() -> None:
    """Предел хвоста не входит в запись: другой N читает ту же запись (демо)."""
    lines = _fake().daemon_logs(500)
    assert len(lines) == 20


def test_daemon_logs_follow_has_no_record() -> None:
    with pytest.raises(SbxError) as exc:
        _fake().daemon_logs_follow()
    assert exc.value.body.code == "sbx.demo_no_record"


def test_parse_settings_list_tolerates_garbage() -> None:
    entries = parse_settings_list([{"key": "a", "value": 1}, "junk", 5], raw="")
    assert [entry.key for entry in entries] == ["a", "", ""]
    assert entries[0].value == 1
    assert entries[0].default is None


def test_split_log_lines_drops_trailing_newline() -> None:
    assert split_log_lines("a\nb\n") == ["a", "b"]
    assert split_log_lines("") == []
