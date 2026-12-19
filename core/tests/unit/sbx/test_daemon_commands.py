"""Команды управления демоном адаптера (T-3.6.1): аргументы, отрыв, подделка, возможность.

``daemon start`` идёт через ``run_detached`` хоста (без объекта задания и без
``_active``); ``daemon restart``/``daemon stop`` — обычные текстовые команды
через ``_run``. Возможность ``--detach`` — ключ ``daemon_detach`` таблицы 7.6
и проба справки ``daemon start --help``.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.platform.processes import ProcessResult, ProcessRunner
from sbx_studio.sbx.capability_table import (
    KEY_DAEMON_DETACH,
    PROBES,
    VERIFIED_MAX,
    VERIFIED_MIN,
    has_flag,
    table_capabilities,
)
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.diagnostics import (
    daemon_restart_args,
    daemon_start_args,
    daemon_status_args,
    daemon_stop_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"

HELP_WITH_DETACH = (
    "Usage: sbx daemon start [OPTIONS]\n"
    "  --detach          Run daemon in background\n"
    "  --policy TEXT     Startup policy\n"
)
HELP_WITHOUT_DETACH = "Usage: sbx daemon start [OPTIONS]\n  --policy TEXT  Startup policy\n"


def test_arg_builders_are_stable() -> None:
    """Аргументы команд демона — контракт с обработчиками операций: не менять молча."""
    assert daemon_start_args() == ["daemon", "start", "--detach"]
    assert daemon_start_args(detach=False) == ["daemon", "start"]
    assert daemon_restart_args() == ["daemon", "restart"]
    assert daemon_stop_args() == ["daemon", "stop"]
    assert daemon_status_args() == ["daemon", "status"]


class _StubHandle:
    def __init__(self, result: ProcessResult) -> None:
        self._result = result

    def wait(self, timeout: float | None = None) -> ProcessResult:
        del timeout
        return self._result


class _StubRunner:
    """Бегунок-заглушка: отдает заданный итог и запоминает аргументы вызовов."""

    def __init__(self, result: ProcessResult) -> None:
        self._result = result
        self.started: list[list[str]] = []
        self.detached: list[list[str]] = []

    def start(self, args: Sequence[str], **_kwargs: object) -> _StubHandle:
        self.started.append(list(args))
        return _StubHandle(self._result)

    def run_detached(self, args: Sequence[str], **_kwargs: object) -> ProcessResult:
        self.detached.append(list(args))
        return self._result


def _result(exit_code: int = 0, stdout: str = "", stderr: str = "") -> ProcessResult:
    return ProcessResult(exit_code=exit_code, stdout=stdout, stderr=stderr, duration_ms=1)


def test_daemon_start_goes_through_run_detached() -> None:
    """Запуск демона — мимо ``_run``: без объекта задания и без отмены клиента."""
    runner = _StubRunner(_result(stdout="Daemon started"))
    client = SbxClient(runner=cast(ProcessRunner, runner), executable="sbx")

    output = client.daemon_start()

    assert output == "Daemon started"
    assert runner.detached == [["sbx", "daemon", "start", "--detach"]]
    assert runner.started == []


def test_daemon_start_without_detach_keeps_flag_off() -> None:
    runner = _StubRunner(_result())
    client = SbxClient(runner=cast(ProcessRunner, runner), executable="sbx")

    client.daemon_start(detach=False)

    assert runner.detached == [["sbx", "daemon", "start"]]


def test_daemon_start_failure_gives_command_failed() -> None:
    runner = _StubRunner(_result(exit_code=3, stderr="daemon: port is busy"))
    client = SbxClient(runner=cast(ProcessRunner, runner), executable="sbx")

    with pytest.raises(SbxError) as exc:
        client.daemon_start()
    assert exc.value.body.code == "sbx.command_failed"
    assert exc.value.body.params.get("exitCode") == 3
    assert "port is busy" in exc.value.body.output


def test_daemon_start_missing_executable_gives_start_failed() -> None:
    class _MissingRunner(_StubRunner):
        def run_detached(self, args: Sequence[str], **_kwargs: object) -> ProcessResult:
            raise FileNotFoundError("sbx is not installed")

    runner = _MissingRunner(_result())
    client = SbxClient(runner=cast(ProcessRunner, runner), executable="sbx")

    with pytest.raises(SbxError) as exc:
        client.daemon_start()
    assert exc.value.body.code == "sbx.start_failed"


def test_daemon_restart_and_stop_are_text_commands() -> None:
    """Перезапуск и остановка идут обычным порядком: ``_run`` с таймаутом."""
    runner = _StubRunner(_result(stdout="Restarted"))
    client = SbxClient(runner=cast(ProcessRunner, runner), executable="sbx")

    assert client.daemon_restart() == "Restarted"
    assert client.daemon_stop() == "Restarted"
    assert runner.started == [
        ["sbx", "daemon", "restart"],
        ["sbx", "daemon", "stop"],
    ]
    assert runner.detached == []


def test_daemon_restart_failure_gives_command_failed() -> None:
    runner = _StubRunner(_result(exit_code=1, stderr="failed"))
    client = SbxClient(runner=cast(ProcessRunner, runner), executable="sbx")

    with pytest.raises(SbxError) as exc:
        client.daemon_restart()
    assert exc.value.body.params.get("exitCode") == 1


def test_daemon_control_has_no_demo_records() -> None:
    """Записей этих команд в демо-наборе нет: подделка отвечает demo_no_record."""
    fake = FakeSbx(RecordStore(FIXTURES))
    for call in (
        fake.daemon_start,
        fake.daemon_restart,
        fake.daemon_stop,
    ):
        with pytest.raises(SbxError) as exc:
            call()
        assert exc.value.body.code == "sbx.demo_no_record"


def test_daemon_detach_is_in_verified_table() -> None:
    """``--detach`` доступен во всех проверенных версиях (справка 0.57.0)."""
    for version in (
        f"{VERIFIED_MIN[0]}.{VERIFIED_MIN[1]}.{VERIFIED_MIN[2]}",
        f"{VERIFIED_MAX[0]}.{VERIFIED_MAX[1]}.{VERIFIED_MAX[2]}",
    ):
        table = table_capabilities(version)
        assert table is not None
        assert table[KEY_DAEMON_DETACH] is True


def test_daemon_detach_probe_uses_start_help() -> None:
    probe = next(p for p in PROBES if p.key == KEY_DAEMON_DETACH)
    assert probe.args == ("daemon", "start", "--help")
    assert probe.requires_flag == "--detach"
    assert has_flag(HELP_WITH_DETACH, "--detach") is True
    assert has_flag(HELP_WITHOUT_DETACH, "--detach") is False
    # Границы слов: --detach не совпадает с --detach-logs.
    assert has_flag("  --detach-logs  Follow the log\n", "--detach") is False
