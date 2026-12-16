"""Команды `sbx-studio` без `serve`: открыть интерфейс, status, stop (T-1.9.2)."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio import cli
from sbx_studio.app import launcher
from sbx_studio.app.launcher import LaunchResult, StatusResult, StopResult
from sbx_studio.platform.opener import open_url

TICKET_URL = "http://127.0.0.1:5055/#t=ticket-xyz"


class FakeLauncher:
    """Подменяет функции launcher: помнит аргументы вызовов, результат задаёт тест."""

    def __init__(self) -> None:
        self.open_kwargs: dict[str, Any] | None = None
        self.status_kwargs: dict[str, Any] | None = None
        self.stop_kwargs: dict[str, Any] | None = None
        self.running = True
        self.stop_result = StopResult(True, True, True)

    def open_or_start(self, **kwargs: Any) -> LaunchResult:
        self.open_kwargs = kwargs
        opener = kwargs.get("opener")
        if opener is not None and opener is not open_url:
            cast("Callable[[str], object]", opener)(TICKET_URL)
        return LaunchResult(url=TICKET_URL, started=True, port=5055, pid=10, demo=False)

    def status(self, **kwargs: Any) -> StatusResult:
        self.status_kwargs = kwargs
        if self.running:
            return StatusResult(running=True, pid=10, port=5055, version="0.1.0.dev0", demo=False)
        return StatusResult(running=False, pid=None, port=None, version=None, demo=False)

    def stop(self, **kwargs: Any) -> StopResult:
        self.stop_kwargs = kwargs
        return self.stop_result


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch) -> FakeLauncher:
    fake = FakeLauncher()
    monkeypatch.setattr(launcher, "open_or_start", fake.open_or_start)
    monkeypatch.setattr(launcher, "status", fake.status)
    monkeypatch.setattr(launcher, "stop", fake.stop)
    return fake


def test_open_prints_address_without_ticket(
    fake: FakeLauncher, capsys: pytest.CaptureFixture[str]
) -> None:
    """С браузером печатается адрес без билета: билет одноразовый и уже уходит в окно."""
    assert cli.main(["--data-dir", "D:/data"]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report == {"url": "http://127.0.0.1:5055/", "started": True, "port": 5055}
    assert fake.open_kwargs == {
        "data_dir": Path("D:/data"),
        "demo": False,
        "opener": open_url,
    }


def test_open_without_browser_prints_ticket_address(
    fake: FakeLauncher, capsys: pytest.CaptureFixture[str]
) -> None:
    assert cli.main(["--demo", "--no-browser"]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["url"] == TICKET_URL
    assert fake.open_kwargs is not None
    assert fake.open_kwargs["data_dir"] is None
    assert fake.open_kwargs["demo"] is True


def test_open_failure_is_reported_on_stderr(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    def broken(**_kwargs: Any) -> LaunchResult:
        raise launcher.LauncherError("core did not report ready within 15s")

    monkeypatch.setattr(launcher, "open_or_start", broken)
    assert cli.main([]) == cli.EXIT_FAILED
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "did not report ready" in captured.err


def test_status_running_exits_zero(fake: FakeLauncher, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["status", "--data-dir", "D:/data"]) == 0
    report = json.loads(capsys.readouterr().out)
    assert report["running"] is True
    assert report["port"] == 5055
    assert fake.status_kwargs == {"data_dir": Path("D:/data")}


def test_status_stopped_exits_with_three(
    fake: FakeLauncher, capsys: pytest.CaptureFixture[str]
) -> None:
    fake.running = False
    assert cli.main(["status"]) == cli.EXIT_NOT_RUNNING
    assert json.loads(capsys.readouterr().out)["running"] is False


def test_stop_reports_outcome(fake: FakeLauncher, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["stop"]) == 0
    assert json.loads(capsys.readouterr().out) == {
        "running_before": True,
        "exit_requested": True,
        "stopped": True,
    }


def test_stop_when_core_refuses_exits_with_failure(
    fake: FakeLauncher, capsys: pytest.CaptureFixture[str]
) -> None:
    fake.stop_result = StopResult(True, True, False)
    assert cli.main(["stop"]) == cli.EXIT_FAILED
    assert json.loads(capsys.readouterr().out)["stopped"] is False


def test_version_flag() -> None:
    with pytest.raises(SystemExit) as caught:
        cli.build_parser().parse_args(["--version"])
    assert caught.value.code == 0
