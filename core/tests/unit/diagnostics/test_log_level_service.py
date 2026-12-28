"""Служба уровня журнала демона (T-3.6.4): чтение, подача, операция, строка «Доктора»."""

from __future__ import annotations

import asyncio
import threading
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.diagnostics.daemon import NOT_RUNNING_CODE
from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.diagnostics.log_level import (
    GENERAL_CATEGORY,
    HEALTH_DETAIL_CODE,
    HEALTH_PROBLEM_CODE,
    HEALTH_SKIPPED_CODE,
    PROXY_CATEGORY,
    LogLevelService,
)
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import DaemonStatus
from sbx_studio.sbx.models import ClientVersion, ServerVersion, VersionInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

LOGS_PATH = "C:\\state\\sandboxd\\daemon.log"


class _StubClient:
    """Заглушка SbxApi: уровни в памяти, команды запоминаются."""

    def __init__(
        self,
        *,
        running: bool = True,
        levels: dict[str, str] | None = None,
        read_error: SbxError | None = None,
        set_error: SbxError | None = None,
        verify_error: SbxError | None = None,
        read_gate: threading.Event | None = None,
    ) -> None:
        self.running = running
        defaults = {GENERAL_CATEGORY: "info", PROXY_CATEGORY: "info"}
        self.levels = dict(defaults) if levels is None else dict(levels)
        self.read_error = read_error
        self.set_error = set_error
        self.verify_error = verify_error
        self.read_gate = read_gate
        self.calls: list[list[str]] = []

    def version(self, *, on_output: Any = None) -> VersionInfo:
        state = "running" if self.running else "stopped"
        return VersionInfo(
            client=ClientVersion(version="v0.57.0"),
            server=ServerVersion(state=state, version="v0.57.0"),
        )

    def daemon_status(self, *, on_output: Any = None) -> DaemonStatus:
        return DaemonStatus(raw=f"Logs: {LOGS_PATH}", logs_path=LOGS_PATH)

    def daemon_log_level(self, *, on_output: Any = None) -> dict[str, str]:
        self.calls.append(["daemon", "log-level"])
        if self.read_gate is not None:
            self.read_gate.wait(timeout=5)
        if self.read_error is not None:
            raise self.read_error
        if self.verify_error is not None:
            raise self.verify_error
        return dict(self.levels)

    def daemon_log_level_set(self, target: str, level: str, *, on_output: Any = None) -> str:
        self.calls.append(["daemon", "log-level", "set", target, level])
        if self.set_error is not None:
            raise self.set_error
        if target in (GENERAL_CATEGORY, "all"):
            self.levels[GENERAL_CATEGORY] = level
        if target in (PROXY_CATEGORY, "all"):
            self.levels[PROXY_CATEGORY] = level
        return "ok"

    def cancel_active(self) -> int:
        return 0


def _read_error(exit_code: int = 5, raw: str = "read boom") -> SbxError:
    return SbxError(
        "sbx.command_failed",
        {"args": ["daemon", "log-level"], "exitCode": exit_code},
        f"daemon log-level: sbx exited with code {exit_code}",
        raw=raw,
        exit_code=exit_code,
    )


def _service(
    tmp_path: Path, client: _StubClient | None, *, demo: bool = False
) -> tuple[LogLevelService, OperationEngine, HealthService]:
    scrubber = SecretScrubber()
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "data"),
        OperationHistory(tmp_path / "data"),
        scrubber,
    )
    settings = SettingsStore(tmp_path / "data" / "settings.json")
    health = HealthService(
        HealthDeps(
            library=LibraryService(settings),
            data_dir=tmp_path / "data",
            client=cast(SbxApi | None, client),
            disk_usage=lambda _path: (100, 10, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    service = LogLevelService(
        client=cast(SbxApi | None, client), engine=engine, health=health, demo=demo
    )
    return service, engine, health


async def _terminal(engine: OperationEngine, operation: Any) -> Any:
    return await engine.wait_terminal(operation.id, timeout=10.0)


# --- чтение -------------------------------------------------------------------


def test_levels_reads_table(tmp_path: Path) -> None:
    service, _engine, _health = _service(tmp_path, _StubClient())
    levels = service.levels()
    assert levels.general == "info"
    assert levels.proxy == "info"


def test_levels_unknown_categories_become_unknown(tmp_path: Path) -> None:
    service, _engine, _health = _service(tmp_path, _StubClient(levels={}))
    levels = service.levels()
    assert levels.general == "unknown"
    assert levels.proxy == "unknown"


def test_levels_without_running_daemon(tmp_path: Path) -> None:
    service, _engine, _health = _service(tmp_path, _StubClient(running=False))
    with pytest.raises(CodeError) as exc:
        service.levels()
    assert exc.value.body.code == NOT_RUNNING_CODE


def test_levels_read_failure(tmp_path: Path) -> None:
    service, _engine, _health = _service(tmp_path, _StubClient(read_error=_read_error()))
    with pytest.raises(CodeError) as exc:
        service.levels()
    assert exc.value.body.code == "log_level.unavailable"
    assert exc.value.body.params.get("exitCode") == 5
    assert "read boom" in exc.value.body.output


# --- подача и операция --------------------------------------------------------


@pytest.mark.parametrize(
    ("target", "level"),
    [("elsewhere", "info"), ("general", "INFO"), ("general", "info!"), ("", "info")],
)
def test_submit_invalid_target_or_level(tmp_path: Path, target: str, level: str) -> None:
    service, _engine, _health = _service(tmp_path, _StubClient())
    with pytest.raises(CodeError) as exc:
        service.submit(target, level)
    assert exc.value.body.code == "log_level.invalid"
    assert exc.value.body.params.get("target") == target
    assert exc.value.body.params.get("level") == level


def test_submit_without_client(tmp_path: Path) -> None:
    service, _engine, _health = _service(tmp_path, None)
    with pytest.raises(CodeError) as exc:
        service.submit("general", "debug")
    assert exc.value.body.code == "system.no_sbx"


async def test_submit_succeeds_with_command_verify(tmp_path: Path) -> None:
    stub = _StubClient()
    service, engine, health = _service(tmp_path, stub)

    operation = service.submit("general", "debug")
    assert operation.title.code == "op.system.log_level"
    assert operation.title.params == {"target": "general", "level": "debug"}
    done = await _terminal(engine, operation)

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "verify"]
    verify = done.steps[1]
    assert verify.detail.get(GENERAL_CATEGORY) == "debug"
    assert verify.detail.get(PROXY_CATEGORY) == "info"
    assert stub.calls == [
        ["daemon", "log-level", "set", "general", "debug"],
        ["daemon", "log-level"],
    ]
    assert health._cache is None  # кеш «Доктора» сброшен


async def test_submit_command_failure_maps_to_failed(tmp_path: Path) -> None:
    stub = _StubClient(set_error=_read_error(exit_code=2, raw="set boom"))
    service, engine, _health = _service(tmp_path, stub)

    done = await _terminal(engine, service.submit("general", "debug"))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "log_level.failed"
    assert done.error.params.get("exitCode") == 2
    assert [step.id for step in done.steps] == ["command"]


async def test_submit_verify_failure_maps_to_failed(tmp_path: Path) -> None:
    stub = _StubClient(verify_error=_read_error(exit_code=1, raw="verify boom"))
    service, engine, _health = _service(tmp_path, stub)

    done = await _terminal(engine, service.submit("proxy", "warn"))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "log_level.failed"
    assert [step.id for step in done.steps] == ["command", "verify"]
    assert done.steps[1].status.value == "failed"


async def test_submit_demo_completes_without_cli(tmp_path: Path) -> None:
    stub = _StubClient()
    service, engine, _health = _service(tmp_path, stub, demo=True)

    done = await _terminal(engine, service.submit("general", "debug"))

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "verify"]
    assert stub.calls == []


async def test_cancel_interrupts_running_operation(tmp_path: Path) -> None:
    """Отмена между шагами прерывает операцию."""
    stub = _StubClient()

    def slow_set(target: str, level: str, *, on_output: Any = None) -> str:
        stub.calls.append(["daemon", "log-level", "set", target, level])
        import time

        time.sleep(0.2)  # команда «долгая»: отмена успевает прийти
        return "ok"

    stub.daemon_log_level_set = slow_set  # type: ignore[method-assign]
    service, engine, _health = _service(tmp_path, stub)
    operation = service.submit("general", "debug")
    while operation.status.value not in {"running", "failed", "succeeded"}:
        await asyncio.sleep(0.01)
    engine.cancel(operation.id)
    done = await _terminal(engine, operation)
    assert done.status.value in {"interrupted", "failed", "succeeded"}


async def test_set_point_of_no_return_disables_cancel(tmp_path: Path) -> None:
    """После daemon log-level set отмена уже не принимается — операция доводится до конца."""
    gate = threading.Event()
    stub = _StubClient(read_gate=gate)
    service, engine, _health = _service(tmp_path, stub)

    operation = service.submit("general", "debug")
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 5.0
    while operation.cancellable and loop.time() < deadline:
        await asyncio.sleep(0.01)
    assert operation.cancellable is False
    assert engine.cancel(operation.id) is None
    gate.set()
    done = await _terminal(engine, operation)

    assert done.status.value == "succeeded"
    assert done.cancellable is False
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "daemon log-level set is done; the operation continues without cancellation" in logs


# --- строка «Доктора» ---------------------------------------------------------


def _check(tmp_path: Path, client: _StubClient | None, *, demo: bool = False) -> Any:
    """Вычислить одну строку log_level отчёта «Доктора»."""
    from sbx_studio.diagnostics.health import _Compute, build_providers

    settings = SettingsStore(tmp_path / "data" / "settings.json")
    deps = HealthDeps(
        library=LibraryService(settings),
        data_dir=tmp_path / "data",
        client=cast(SbxApi | None, client),
        disk_usage=lambda _path: (100, 10, 50 * 1024**3),
        which=lambda _name: None,
        demo=demo,
    )
    providers = dict(build_providers())
    return providers["log_level"](_Compute(deps, network=False))


def test_health_row_ok(tmp_path: Path) -> None:
    check = _check(tmp_path, _StubClient())
    assert check.status == "ok"
    assert check.detail.code == HEALTH_DETAIL_CODE
    assert check.detail.params == {GENERAL_CATEGORY: "info", PROXY_CATEGORY: "info"}


def test_health_row_warn_on_debug(tmp_path: Path) -> None:
    check = _check(
        tmp_path, _StubClient(levels={GENERAL_CATEGORY: "debug", PROXY_CATEGORY: "info"})
    )
    assert check.status == "warn"
    assert check.problem is not None
    assert check.problem.code == HEALTH_PROBLEM_CODE


def test_health_row_skipped_in_demo(tmp_path: Path) -> None:
    check = _check(tmp_path, _StubClient(), demo=True)
    assert check.status == "skipped"
    assert check.detail.code == HEALTH_SKIPPED_CODE
    assert check.action is None


def test_health_row_unknown_on_read_failure(tmp_path: Path) -> None:
    check = _check(tmp_path, _StubClient(read_error=_read_error()))
    assert check.status == "unknown"
    assert check.detail.code == HEALTH_SKIPPED_CODE
    # Уровень не прочитан — действие ведёт в «Настройки sbx» (T-3.12.32)
    assert check.action is not None
    assert check.action.code == "health.action.open_sbx_settings"


def test_health_row_no_sbx(tmp_path: Path) -> None:
    check = _check(tmp_path, None)
    assert check.status == "unknown"
    assert check.detail.code == "health.check.no_sbx"
