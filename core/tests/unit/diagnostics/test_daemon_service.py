"""Служба управления демоном (T-3.6.1): обработчики операций и автозапуск.

Поддельный клиент запоминает вызовы и умеет менять состояние (запуск поднимает
демон, остановка кладёт) — как настоящий CLI. Время ожидания и такты
передаются службе, чтобы тесты не ждали полные 60 секунд.
"""

from __future__ import annotations

import asyncio
import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from sbx_studio.diagnostics.daemon import DaemonService
from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.capabilities import CapabilitySnapshot
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import DaemonStatus
from sbx_studio.sbx.models import ClientVersion, ServerVersion, VersionInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

FAST_TIMING = {
    "wait_sec": 0.4,
    "wait_slice_sec": 0.05,
    "verify_sec": 0.4,
    "stop_verify_sec": 0.4,
}


class _CountingHealth(HealthService):
    """Служба здоровья со счётчиком сбросов кеша."""

    def __init__(self, deps: HealthDeps) -> None:
        super().__init__(deps)
        self.invalidated = 0

    def invalidate(self) -> None:
        self.invalidated += 1
        super().invalidate()


class _StubClient:
    """Заглушка SbxApi: состояние демона в памяти, команды запоминаются."""

    def __init__(
        self,
        *,
        state: str = "stopped",
        start_error: SbxError | None = None,
        restart_error: SbxError | None = None,
        stop_error: SbxError | None = None,
        version_error: Exception | None = None,
        daemon_status_gate: threading.Event | None = None,
        version_gate: threading.Event | None = None,
    ) -> None:
        self.daemon_state = state
        self.start_error = start_error
        self.restart_error = restart_error
        self.stop_error = stop_error
        self.version_error = version_error
        self.daemon_status_gate = daemon_status_gate
        self.version_gate = version_gate
        self.calls: list[list[str]] = []

    def version(self, *, on_output: Any = None) -> VersionInfo:
        if self.version_gate is not None:
            self.version_gate.wait(timeout=5)
        if self.version_error is not None:
            raise self.version_error
        return VersionInfo(
            client=ClientVersion(version="v0.57.0"),
            server=ServerVersion(state=self.daemon_state, version="v0.57.0"),
        )

    def daemon_status(self, *, on_output: Any = None) -> DaemonStatus:
        if self.daemon_status_gate is not None:
            self.daemon_status_gate.wait(timeout=5)
        return DaemonStatus(raw=f"Status:  ● {self.daemon_state}", state=self.daemon_state)

    def daemon_start(self, *, detach: bool = True, on_output: Any = None) -> str:
        args = ["daemon", "start"] + (["--detach"] if detach else [])
        self.calls.append(args)
        if self.start_error is not None:
            raise self.start_error
        self.daemon_state = "running"
        return "Daemon started"

    def daemon_restart(self, *, on_output: Any = None) -> str:
        self.calls.append(["daemon", "restart"])
        if self.restart_error is not None:
            raise self.restart_error
        self.daemon_state = "running"
        return "Restarted"

    def daemon_stop(self, *, on_output: Any = None) -> str:
        self.calls.append(["daemon", "stop"])
        if self.stop_error is not None:
            raise self.stop_error
        self.daemon_state = "stopped"
        return "Stopped"

    def cancel_active(self) -> int:
        return 0


def _command_failed(what: str, exit_code: int = 3, raw: str = "boom happened") -> SbxError:
    return SbxError(
        "sbx.command_failed",
        {"args": ["daemon", what], "exitCode": exit_code},
        f"daemon {what}: sbx exited with code {exit_code}",
        raw=raw,
        exit_code=exit_code,
    )


def _harness(
    tmp_path: Path,
    client: _StubClient | None,
    *,
    demo: bool = False,
    capabilities: Any = None,
    settings: SettingsStore | None = None,
    **timing: float,
) -> tuple[DaemonService, OperationEngine, _CountingHealth]:
    scrubber = SecretScrubber()
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "data"),
        OperationHistory(tmp_path / "data"),
        scrubber,
    )
    settings_store = settings or SettingsStore(tmp_path / "data" / "settings.json")
    health = _CountingHealth(
        HealthDeps(
            library=LibraryService(settings_store),
            data_dir=tmp_path / "data",
            client=cast(SbxApi | None, client),
            disk_usage=lambda _path: (100, 10, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    service = DaemonService(
        client=cast(SbxApi | None, client),
        engine=engine,
        health=health,
        settings=settings_store,
        capabilities=cast(Any, capabilities),
        demo=demo,
        **(timing or FAST_TIMING),
    )
    return service, engine, health


async def _terminal(engine: OperationEngine, operation: Any) -> Any:
    return await engine.wait_terminal(operation.id, timeout=10.0)


async def _wait_uncancellable(operation: Any) -> None:
    """Ждёт точку невозврата: операция идёт, но уже не отменяется."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 5.0
    while operation.cancellable and loop.time() < deadline:
        await asyncio.sleep(0.01)
    assert operation.cancellable is False


def _stub_capability(detach: bool) -> Any:
    """Снимок возможностей с заданным ``daemon_detach``; discover без вызовов CLI."""
    snapshot = CapabilitySnapshot(
        version=VersionInfo(
            client=ClientVersion(version="v0.99.0"),
            server=ServerVersion(state="stopped", version="v0.99.0"),
        ),
        capabilities={"daemon_detach": detach},
        checked_via="help",
    )
    return SimpleNamespace(discover=lambda: snapshot)


# --- операции -----------------------------------------------------------------


async def test_start_succeeds_with_command_wait_verify(tmp_path: Path) -> None:
    stub = _StubClient(state="stopped")
    service, engine, health = _harness(tmp_path, stub)

    operation = service.submit("start")
    done = await _terminal(engine, operation)

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "wait", "verify"]
    assert stub.calls == [["daemon", "start", "--detach"]]
    assert done.title.code == "op.system.daemon.start"
    assert health.invalidated == 1


async def test_start_command_failure_maps_to_daemon_start_failed(tmp_path: Path) -> None:
    stub = _StubClient(state="stopped", start_error=_command_failed("start"))
    service, engine, health = _harness(tmp_path, stub)

    done = await _terminal(engine, service.submit("start"))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "daemon.start_failed"
    assert done.error.params.get("exitCode") == 3
    assert [step.id for step in done.steps] == ["command"]
    assert done.steps[0].status.value == "failed"
    # Вывод неудавшейся команды — в журнале операции.
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "boom happened" in logs
    assert health.invalidated == 1


async def test_start_wait_timeout_gives_not_ready(tmp_path: Path) -> None:
    """Демон не поднялся за отведённое время: код daemon.not_ready с параметром timeout."""
    stub = _StubClient(state="stopped")

    # Команда прошла, но демон не поднялся: шаг wait опрашивает daemon status.
    def start_leaves_status_down(*, detach: bool = True, on_output: Any = None) -> str:
        stub.calls.append(["daemon", "start"] + (["--detach"] if detach else []))
        return "Daemon started"

    stub.daemon_start = start_leaves_status_down  # type: ignore[method-assign]
    service, engine, _health = _harness(tmp_path, stub)

    done = await _terminal(engine, service.submit("start"))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "daemon.not_ready"
    assert done.error.params.get("timeout") == 1  # ceil(0.4)
    assert [step.id for step in done.steps] == ["command", "wait"]


async def test_start_without_detach_capability(tmp_path: Path) -> None:
    """Нет возможности --detach: daemon.detach_unsupported, команда не запускается."""
    stub = _StubClient(state="stopped")
    service, engine, _health = _harness(tmp_path, stub, capabilities=_stub_capability(False))

    done = await _terminal(engine, service.submit("start"))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "daemon.detach_unsupported"
    assert stub.calls == []
    assert done.steps == []


async def test_restart_succeeds_and_fails_with_own_code(tmp_path: Path) -> None:
    stub = _StubClient(state="running")
    service, engine, _health = _harness(tmp_path, stub)

    done = await _terminal(engine, service.submit("restart"))
    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "wait", "verify"]
    assert stub.calls == [["daemon", "restart"]]

    failing = _StubClient(state="running", restart_error=_command_failed("restart", exit_code=1))
    service2, engine2, _health2 = _harness(tmp_path, failing)
    failed = await _terminal(engine2, service2.submit("restart"))
    assert failed.status.value == "failed"
    assert failed.error is not None
    assert failed.error.code == "daemon.restart_failed"
    assert failed.error.params.get("exitCode") == 1


async def test_stop_succeeds_without_wait_step(tmp_path: Path) -> None:
    stub = _StubClient(state="running")
    service, engine, _health = _harness(tmp_path, stub)

    done = await _terminal(engine, service.submit("stop"))

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "verify"]
    assert stub.calls == [["daemon", "stop"]]


async def test_stop_failure_and_still_running(tmp_path: Path) -> None:
    failing = _StubClient(state="running", stop_error=_command_failed("stop"))
    service, engine, _health = _harness(tmp_path, failing)
    failed = await _terminal(engine, service.submit("stop"))
    assert failed.error is not None
    assert failed.error.code == "daemon.stop_failed"

    # Остановка прошла, но демон не ушел за отведенное время.
    stubborn = _StubClient(state="running")

    def stop_leaves_running(*, on_output: Any = None) -> str:
        stubborn.calls.append(["daemon", "stop"])
        return "Stopped"

    stubborn.daemon_stop = stop_leaves_running  # type: ignore[method-assign]
    service2, engine2, _health2 = _harness(tmp_path, stubborn)
    done = await _terminal(engine2, service2.submit("stop"))
    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "daemon.not_ready"
    assert [step.id for step in done.steps] == ["command", "verify"]


async def test_restart_point_of_no_return_disables_cancel(tmp_path: Path) -> None:
    """После daemon restart отмена уже не принимается — операция доводится до конца."""
    gate = threading.Event()
    stub = _StubClient(state="running", daemon_status_gate=gate)
    service, engine, _health = _harness(tmp_path, stub)

    operation = service.submit("restart")
    await _wait_uncancellable(operation)
    assert engine.cancel(operation.id) is None
    gate.set()
    done = await _terminal(engine, operation)

    assert done.status.value == "succeeded"
    assert done.cancellable is False
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "daemon restart is done; the operation continues without cancellation" in logs


async def test_stop_point_of_no_return_disables_cancel(tmp_path: Path) -> None:
    """После daemon stop отмена уже не принимается — операция доводится до конца."""
    gate = threading.Event()
    stub = _StubClient(state="running", version_gate=gate)
    service, engine, _health = _harness(tmp_path, stub)

    operation = service.submit("stop")
    await _wait_uncancellable(operation)
    assert engine.cancel(operation.id) is None
    gate.set()
    done = await _terminal(engine, operation)

    assert done.status.value == "succeeded"
    assert done.cancellable is False
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "daemon stop is done; the operation continues without cancellation" in logs


async def test_demo_completes_without_cli_calls(tmp_path: Path) -> None:
    stub = _StubClient(state="stopped")
    service, engine, _health = _harness(tmp_path, stub, demo=True)

    done = await _terminal(engine, service.submit("start"))

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["command", "wait", "verify"]
    assert stub.calls == []


def test_submit_without_client_gives_no_sbx(tmp_path: Path) -> None:
    service, _engine, _health = _harness(tmp_path, None)
    with pytest.raises(CodeError) as exc:
        service.submit("start")
    assert exc.value.body.code == "system.no_sbx"


def test_submit_unknown_action_is_rejected(tmp_path: Path) -> None:
    stub = _StubClient()
    service, _engine, _health = _harness(tmp_path, stub)
    with pytest.raises(CodeError) as exc:
        service.submit("pause")
    assert exc.value.body.code == "daemon.action_unknown"
    assert stub.calls == []


async def test_cancel_during_wait_interrupts(tmp_path: Path) -> None:
    stub = _StubClient(state="stopped")
    # Запуск не поднимает демон: операция застревает в шаге wait и отменяется.
    stub.calls.append(["daemon", "start"])

    def start_leaves_down(*, detach: bool = True, on_output: Any = None) -> str:
        del detach, on_output
        return "Daemon started"

    stub.daemon_start = start_leaves_down  # type: ignore[method-assign]
    service, engine, _health = _harness(
        tmp_path, stub, wait_sec=5.0, wait_slice_sec=FAST_TIMING["wait_slice_sec"]
    )

    operation = service.submit("start")
    while operation.status.value not in {"running", "failed", "succeeded"}:
        await asyncio.sleep(0.01)
    engine.cancel(operation.id)
    done = await _terminal(engine, operation)

    assert done.status.value == "interrupted"
    assert done.error is not None
    assert done.error.code == "op.cancelled"


# --- автозапуск ---------------------------------------------------------------


async def test_autostart_submits_one_start_when_daemon_is_stopped(tmp_path: Path) -> None:
    stub = _StubClient(state="stopped")
    service, engine, _health = _harness(tmp_path, stub)

    await service.autostart_once()

    starts = [op for op in engine.list(limit=50) if op.type == "system.daemon.start"]
    assert len(starts) == 1
    done = await _terminal(engine, starts[0])
    assert done.status.value == "succeeded"
    # Повторный вызов (после успеха) подал бы вторую операцию — он не нужен:
    # автозапуск один на старт ядра, здесь проверяем, что операция именно запуска.
    assert done.title.code == "op.system.daemon.start"


async def test_autostart_skips_when_daemon_is_running(tmp_path: Path) -> None:
    stub = _StubClient(state="running")
    service, engine, _health = _harness(tmp_path, stub)

    await service.autostart_once()

    assert engine.list(limit=50) == []


async def test_autostart_skips_in_demo(tmp_path: Path) -> None:
    stub = _StubClient(state="stopped")
    service, engine, _health = _harness(tmp_path, stub, demo=True)

    await service.autostart_once()

    assert engine.list(limit=50) == []


async def test_autostart_skips_without_client(tmp_path: Path) -> None:
    service, engine, _health = _harness(tmp_path, None)

    await service.autostart_once()

    assert engine.list(limit=50) == []


async def test_autostart_skips_when_setting_is_off(tmp_path: Path) -> None:
    stub = _StubClient(state="stopped")
    settings = SettingsStore(tmp_path / "data" / "settings.json")
    settings.update(lambda s: setattr(s, "daemon_auto_start", False))
    service, engine, _health = _harness(tmp_path, stub, settings=settings)

    await service.autostart_once()

    assert engine.list(limit=50) == []


async def test_autostart_skips_when_check_fails(tmp_path: Path) -> None:
    stub = _StubClient(state="stopped", version_error=RuntimeError("sbx is broken"))
    service, engine, _health = _harness(tmp_path, stub)

    await service.autostart_once()

    assert engine.list(limit=50) == []
