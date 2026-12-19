"""Команды диагностики адаптера: подделка на записях и разбор текста статуса."""

from __future__ import annotations

import threading
from collections.abc import Sequence
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.platform.processes import ProcessResult, ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.diagnostics import (
    daemon_logs_args,
    daemon_logs_follow_args,
    daemon_status_args,
    parse_daemon_status,
    parse_settings_get,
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


def test_parse_settings_list_without_optional_fields_gives_defaults() -> None:
    """Ответ старого CLI без type/description/requires_restart/env_var разбирается."""
    entries = parse_settings_list(
        [{"key": "a", "value": True, "source": "default", "default": False}], raw=""
    )
    entry = entries[0]
    assert entry.type == "unknown"
    assert entry.description == ""
    assert entry.requires_restart is False
    assert entry.env_var is None


def test_parse_settings_list_reads_optional_fields() -> None:
    entries = parse_settings_list(
        [
            {
                "key": "no_proxy.sandbox",
                "value": "",
                "source": "default",
                "default": "",
                "type": "string",
                "description": "No-proxy exception list for sandbox egress only.",
                "requires_restart": True,
                "env_var": "DOCKER_SANDBOXES_NO_PROXY",
            }
        ],
        raw="",
    )
    entry = entries[0]
    assert entry.type == "string"
    assert entry.description == "No-proxy exception list for sandbox egress only."
    assert entry.requires_restart is True
    assert entry.env_var == "DOCKER_SANDBOXES_NO_PROXY"


def test_settings_get_reads_record() -> None:
    """``settings get KEY --format json`` — полная запись одной настройки."""
    entry = _fake().settings_get("telemetry.disabled")
    assert entry.key == "telemetry.disabled"
    assert entry.value is True
    assert entry.source == "override"
    assert entry.type == "bool"
    assert entry.requires_restart is True


def test_parse_settings_get_tolerates_garbage() -> None:
    entry = parse_settings_get("not an object", raw="not an object")
    assert entry.key == ""
    assert entry.type == "unknown"


def test_split_log_lines_drops_trailing_newline() -> None:
    assert split_log_lines("a\nb\n") == ["a", "b"]
    assert split_log_lines("") == []


class _FollowHandle:
    """Дескриптор долгой подписки: живёт, пока её не отменит своё событие."""

    def __init__(self) -> None:
        self.finished = False
        self.cancelled = False
        self._done = threading.Event()

    def cancel(self) -> None:
        self.cancelled = True
        self._done.set()

    def wait(self, timeout: float | None = None) -> ProcessResult:
        if not self._done.wait(timeout):
            raise TimeoutError
        self.finished = True
        return ProcessResult(exit_code=None, stdout="", stderr="", duration_ms=0, cancelled=True)


class _FollowRunner:
    def __init__(self, handle: _FollowHandle) -> None:
        self._handle = handle

    def start(self, args: Sequence[str], **_kwargs: object) -> _FollowHandle:
        del args
        return self._handle


def test_daemon_logs_follow_is_not_touched_by_cancel_active() -> None:
    """Отмена чужой операции (правило сети) не задевает подписку на журнал демона."""
    handle = _FollowHandle()
    client = SbxClient(runner=cast(ProcessRunner, _FollowRunner(handle)), executable="sbx")
    cancel = threading.Event()
    thread = threading.Thread(target=client.daemon_logs_follow, kwargs={"cancel": cancel})
    thread.start()
    try:
        assert client.cancel_active() == 0
        assert handle.cancelled is False
    finally:
        cancel.set()
        thread.join(5)
    assert not thread.is_alive()
    assert handle.cancelled is True
