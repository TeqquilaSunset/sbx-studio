"""Служба места, очистки и скорости записи (T-3.6.2, T-3.6.3): обработчики и чтения.

Поддельный клиент хранит перечни ``prune --dry-run`` и умеет «удалять»:
после ``prune --force`` сухая прогонка возвращает пустой перечень — как
настоящий CLI. Том и пробу записи служба получает подменными функциями.
"""

from __future__ import annotations

import asyncio
import threading
from pathlib import Path
from typing import Any, cast

import pytest
from pydantic import JsonValue

from sbx_studio.diagnostics.daemon import NOT_RUNNING_CODE
from sbx_studio.diagnostics.disk import (
    SPEED_STALLED_BYTES_PER_SECOND,
    DiskService,
    DiskSpeedVerdict,
    cleanup_kind,
)
from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.platform.disk import SpeedProbe
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import DaemonStatus
from sbx_studio.sbx.commands.maintenance_read import (
    DfReport,
    PruneCandidate,
    PruneReport,
    parse_df,
)
from sbx_studio.sbx.models import ClientVersion, ServerVersion, VersionInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

LOGS_PATH = "C:\\state\\sandboxd\\daemon.log"


def _existing_logs_path(tmp_path: Path) -> str:
    """Путь журнала демона внутри существующего каталога состояния."""
    state_dir = tmp_path / "state" / "sandboxd"
    state_dir.mkdir(parents=True)
    return str(state_dir / "daemon.log")


def _prune_report(*names: str) -> PruneReport:
    return PruneReport(
        would_remove=[PruneCandidate(name=name) for name in names],
        skipped_unknown_stop=[],
    )


class _StubClient:
    """Заглушка SbxApi: перечень очистки в памяти, команды запоминаются."""

    def __init__(
        self,
        *,
        running: bool = True,
        df_report: DfReport | None = None,
        df_error: SbxError | None = None,
        dry_run_names: list[str] | None = None,
        dry_run_error: SbxError | None = None,
        prune_error: SbxError | None = None,
        version_error: SbxError | None = None,
        logs_path: str = LOGS_PATH,
        verify_gate: threading.Event | None = None,
    ) -> None:
        self.running = running
        self.logs_path = logs_path
        self.df_report = df_report or DfReport()
        self.df_error = df_error
        self.dry_run_names = list(dry_run_names or [])
        self.dry_run_error = dry_run_error
        self.prune_error = prune_error
        self.version_error = version_error
        self.verify_gate = verify_gate
        self.prune_force_done = False
        self.calls: list[list[str]] = []

    def version(self, *, on_output: Any = None) -> VersionInfo:
        if self.version_error is not None:
            raise self.version_error
        state = "running" if self.running else "stopped"
        return VersionInfo(
            client=ClientVersion(version="v0.57.0"),
            server=ServerVersion(state=state, version="v0.57.0"),
        )

    def daemon_status(self, *, on_output: Any = None) -> DaemonStatus:
        return DaemonStatus(raw=f"Logs: {self.logs_path}", logs_path=self.logs_path)

    def df(self, *, on_output: Any = None) -> DfReport:
        self.calls.append(["df", "--format", "json"])
        if self.df_error is not None:
            raise self.df_error
        return self.df_report

    def prune(self, *, dry_run: bool, on_output: Any = None) -> PruneReport | str:
        self.calls.append(["prune", "--dry-run"] if dry_run else ["prune", "--force"])
        if not dry_run:
            # prune_error — сбой команды --force; сухая прогонка продолжает работать.
            if self.prune_error is not None:
                raise self.prune_error
            self.prune_force_done = True
            self.dry_run_names = []  # --force удаляет остановленные песочницы
            return "pruned"
        if self.prune_force_done and self.verify_gate is not None:
            self.verify_gate.wait(timeout=5)
        if self.dry_run_error is not None:
            raise self.dry_run_error
        return _prune_report(*self.dry_run_names)

    def daemon_log_level(self, *, on_output: Any = None) -> dict[str, str]:
        return {"general": "info", "proxy": "info"}

    def daemon_log_level_set(self, target: str, level: str, *, on_output: Any = None) -> str:
        self.calls.append(["daemon", "log-level", "set", target, level])
        return "ok"

    def cancel_active(self) -> int:
        return 0


def _command_failed(args: list[str], exit_code: int = 4, raw: str = "boom") -> SbxError:
    return SbxError(
        "sbx.command_failed",
        {"args": cast(JsonValue, args), "exitCode": exit_code},
        f"command failed with code {exit_code}",
        raw=raw,
        exit_code=exit_code,
    )


def _service(
    tmp_path: Path,
    client: _StubClient | None,
    *,
    demo: bool = False,
    published: list[tuple[str, dict[str, Any]]] | None = None,
    volume_space: Any = None,
    probe: Any = None,
) -> tuple[DiskService, OperationEngine]:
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

    def publish(kind: str, data: dict[str, Any]) -> None:
        if published is not None:
            published.append((kind, data))

    defaults: dict[str, Any] = {
        "volume_space_of": lambda _path: (10 * 1024**3, 100 * 1024**3),
        "probe": lambda _dir: SpeedProbe(bytes_written=32 * 1024 * 1024, elapsed_sec=1.0),
    }
    if volume_space is not None:
        defaults["volume_space_of"] = volume_space
    if probe is not None:
        defaults["probe"] = probe
    service = DiskService(
        client=cast(SbxApi | None, client),
        engine=engine,
        health=health,
        data_dir=tmp_path / "data",
        publish=publish,
        demo=demo,
        **defaults,
    )
    return service, engine


async def _terminal(engine: OperationEngine, operation: Any) -> Any:
    return await engine.wait_terminal(operation.id, timeout=10.0)


async def _wait_uncancellable(operation: Any) -> None:
    """Ждёт точку невозврата: операция идёт, но уже не отменяется."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 5.0
    while operation.cancellable and loop.time() < deadline:
        await asyncio.sleep(0.01)
    assert operation.cancellable is False


# --- чтения -------------------------------------------------------------------


def test_usage_reads_df_and_volume(tmp_path: Path) -> None:
    stub = _StubClient(
        df_report=parse_df(
            {
                "summaries": [
                    {"type": "Images", "size": 10, "reclaimable": 4, "active": 1, "total_count": 2}
                ]
            },
            raw="",
        )
    )
    service, _engine = _service(tmp_path, stub)
    usage = service.usage()
    assert usage.volume is not None
    assert usage.volume.free_bytes == 10 * 1024**3
    assert usage.volume.total_bytes == 100 * 1024**3
    assert usage.summaries[0].type == "Images"
    assert usage.summaries[0].size == 10


def test_usage_without_running_daemon(tmp_path: Path) -> None:
    service, _engine = _service(tmp_path, _StubClient(running=False))
    with pytest.raises(CodeError) as exc:
        service.usage()
    assert exc.value.body.code == NOT_RUNNING_CODE


def test_usage_df_failure_gives_unavailable(tmp_path: Path) -> None:
    stub = _StubClient(df_error=_command_failed(["df", "--format", "json"]))
    service, _engine = _service(tmp_path, stub)
    with pytest.raises(CodeError) as exc:
        service.usage()
    assert exc.value.body.code == "disk_usage.unavailable"
    assert exc.value.body.params.get("exitCode") == 4
    assert "boom" in exc.value.body.output


def test_cleanup_preview_kinds(tmp_path: Path) -> None:
    stub = _StubClient(dry_run_names=["sbx-kit-builder", "sbxstudio-build-1", "dotnet10"])
    service, _engine = _service(tmp_path, stub)
    preview = service.cleanup_preview()
    kinds = {item.name: item.kind.value for item in preview.candidates}
    assert kinds == {
        "sbx-kit-builder": "kit_builder",
        "sbxstudio-build-1": "app_build",
        "dotnet10": "regular",
    }


def test_cleanup_kind_check_prefix_order() -> None:
    assert cleanup_kind("sbx-kit-builder").value == "kit_builder"
    assert cleanup_kind("sbxstudio-check-7").value == "app_build"
    assert cleanup_kind("sbx-kit-other").value == "regular"


def test_cleanup_preview_failure(tmp_path: Path) -> None:
    service, _engine = _service(
        tmp_path, _StubClient(dry_run_error=_command_failed(["prune", "--dry-run"]))
    )
    with pytest.raises(CodeError) as exc:
        service.cleanup_preview()
    assert exc.value.body.code == "cleanup.preview_failed"
    assert exc.value.body.params.get("exitCode") == 4


# --- операция очистки ---------------------------------------------------------


def test_submit_cleanup_empty_list(tmp_path: Path) -> None:
    service, _engine = _service(tmp_path, _StubClient())
    with pytest.raises(CodeError) as exc:
        service.submit_cleanup([])
    assert exc.value.body.code == "cleanup.empty"


def test_submit_without_client_gives_no_sbx(tmp_path: Path) -> None:
    service, _engine = _service(tmp_path, None)
    with pytest.raises(CodeError) as exc:
        service.submit_cleanup(["dotnet10"])
    assert exc.value.body.code == "system.no_sbx"


async def test_cleanup_succeeds_with_preview_command_verify(tmp_path: Path) -> None:
    stub = _StubClient(dry_run_names=["dotnet10", "sbx-kit-builder"])
    published: list[tuple[str, dict[str, Any]]] = []
    service, engine = _service(tmp_path, stub, published=published)

    done = await _terminal(engine, service.submit_cleanup(["dotnet10", "sbx-kit-builder"]))

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["preview", "command", "verify"]
    assert done.steps[2].detail.get("removed") == 2
    assert done.steps[2].detail.get("remaining") == 0
    assert stub.calls == [
        ["prune", "--dry-run"],
        ["prune", "--force"],
        ["prune", "--dry-run"],
    ]
    assert published == [("sandboxes.changed", {"reason": "disk_cleanup"})]


async def test_cleanup_partial_confirmation_does_not_run_prune(tmp_path: Path) -> None:
    """prune удаляет всех остановленных разом: подтверждение части перечня не запускает команду."""
    stub = _StubClient(dry_run_names=["dotnet10", "sbx-kit-builder", "sbxstudio-build-1"])
    service, engine = _service(tmp_path, stub)

    done = await _terminal(engine, service.submit_cleanup(["dotnet10"]))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "cleanup.preview_changed"
    assert done.error.params == {"added": 2, "removed": 0}
    assert ["prune", "--force"] not in stub.calls
    assert [step.id for step in done.steps] == ["preview"]


async def test_cleanup_preview_changed_aborts(tmp_path: Path) -> None:
    """Перечень изменился после просмотра: ничего не удаляется."""
    stub = _StubClient(dry_run_names=["dotnet10", "new-one"])
    service, engine = _service(tmp_path, stub)

    done = await _terminal(engine, service.submit_cleanup(["dotnet10"]))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "cleanup.preview_changed"
    assert done.error.params.get("added") == 1
    assert done.error.params.get("removed") == 0
    assert ["prune", "--force"] not in stub.calls
    assert [step.id for step in done.steps] == ["preview"]
    assert done.steps[0].status.value == "failed"


async def test_cleanup_command_failure(tmp_path: Path) -> None:
    stub = _StubClient(
        dry_run_names=["dotnet10"],
        prune_error=_command_failed(["prune", "--force"], exit_code=1),
    )
    service, engine = _service(tmp_path, stub)

    done = await _terminal(engine, service.submit_cleanup(["dotnet10"]))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "cleanup.failed"
    assert done.error.params.get("exitCode") == 1
    assert [step.id for step in done.steps] == ["preview", "command"]


async def test_cleanup_verify_remaining_fails(tmp_path: Path) -> None:
    """Имя из подтверждённых осталось в перечне: шаг verify — отказ."""
    stub = _StubClient(dry_run_names=["dotnet10"])

    def stubborn_prune(*, dry_run: bool, on_output: Any = None) -> PruneReport | str:
        stub.calls.append(["prune", "--dry-run"] if dry_run else ["prune", "--force"])
        if dry_run:
            return _prune_report("dotnet10")
        return "pruned but nothing happened"

    stub.prune = stubborn_prune  # type: ignore[method-assign]
    service, engine = _service(tmp_path, stub)

    done = await _terminal(engine, service.submit_cleanup(["dotnet10"]))

    assert done.status.value == "failed"
    assert done.error is not None
    assert done.error.code == "cleanup.failed"
    assert [step.id for step in done.steps] == ["preview", "command", "verify"]
    assert done.steps[2].status.value == "failed"


async def test_cleanup_demo_completes_without_cli(tmp_path: Path) -> None:
    stub = _StubClient(dry_run_names=["dotnet10"])
    service, engine = _service(tmp_path, stub, demo=True)

    done = await _terminal(engine, service.submit_cleanup(["dotnet10"]))

    assert done.status.value == "succeeded"
    assert [step.id for step in done.steps] == ["preview", "command", "verify"]
    assert stub.calls == []


async def test_cleanup_invalidates_health(tmp_path: Path) -> None:
    """Кеш «Доктора» сбрасывается и при успехе, и при отказе операции."""
    stub = _StubClient(dry_run_names=["dotnet10"])
    scrubber = SecretScrubber()
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "data"),
        OperationHistory(tmp_path / "data"),
        scrubber,
    )
    settings = SettingsStore(tmp_path / "data" / "settings.json")

    class _CountingHealth(HealthService):
        def __init__(self, deps: HealthDeps) -> None:
            super().__init__(deps)
            self.invalidated = 0

        def invalidate(self) -> None:
            self.invalidated += 1
            super().invalidate()

    health = _CountingHealth(
        HealthDeps(
            library=LibraryService(settings),
            data_dir=tmp_path / "data",
            client=cast(SbxApi | None, stub),
            disk_usage=lambda _path: (100, 10, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    service = DiskService(
        client=cast(SbxApi | None, stub),
        engine=engine,
        health=health,
        data_dir=tmp_path / "data",
        volume_space_of=lambda _path: (0, 0),
        probe=lambda _dir: SpeedProbe(bytes_written=1, elapsed_sec=1.0),
    )
    done = await _terminal(engine, service.submit_cleanup(["dotnet10"]))
    assert done.status.value == "succeeded"
    assert health.invalidated == 1

    failing = _StubClient(
        dry_run_names=["dotnet10"],
        prune_error=_command_failed(["prune", "--force"]),
    )
    health2 = _CountingHealth(
        HealthDeps(
            library=LibraryService(settings),
            data_dir=tmp_path / "data",
            client=cast(SbxApi | None, failing),
            disk_usage=lambda _path: (100, 10, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    service2 = DiskService(
        client=cast(SbxApi | None, failing),
        engine=engine,
        health=health2,
        data_dir=tmp_path / "data",
        volume_space_of=lambda _path: (0, 0),
        probe=lambda _dir: SpeedProbe(bytes_written=1, elapsed_sec=1.0),
    )
    done2 = await _terminal(engine, service2.submit_cleanup(["dotnet10"]))
    assert done2.status.value == "failed"
    assert health2.invalidated == 1


async def test_cleanup_point_of_no_return_disables_cancel(tmp_path: Path) -> None:
    """После prune --force отмена уже не принимается — операция доводится до конца."""
    gate = threading.Event()
    stub = _StubClient(dry_run_names=["dotnet10"], verify_gate=gate)
    service, engine = _service(tmp_path, stub)

    operation = service.submit_cleanup(["dotnet10"])
    await _wait_uncancellable(operation)
    assert engine.cancel(operation.id) is None
    gate.set()
    done = await _terminal(engine, operation)

    assert done.status.value == "succeeded"
    assert done.cancellable is False
    logs = OperationLogs(tmp_path / "data").read_text(done.id)
    assert "cleanup is done; the operation continues without cancellation" in logs


async def test_cleanup_cancel_waits_for_terminal(tmp_path: Path) -> None:
    stub = _StubClient(dry_run_names=["dotnet10"])
    service, engine = _service(tmp_path, stub)
    operation = service.submit_cleanup(["dotnet10"])
    while operation.status.value not in {"running", "failed", "succeeded"}:
        await asyncio.sleep(0.01)
    engine.cancel(operation.id)
    done = await _terminal(engine, operation)
    assert done.status.value in {"succeeded", "interrupted"}


# --- скорость записи ----------------------------------------------------------


def test_speed_flowing(tmp_path: Path) -> None:
    service, _engine = _service(tmp_path, _StubClient(logs_path=_existing_logs_path(tmp_path)))
    speed = service.speed()
    assert speed.bytes_per_second == 32 * 1024 * 1024
    assert speed.verdict is DiskSpeedVerdict.FLOWING
    assert speed.threshold_bytes_per_second == SPEED_STALLED_BYTES_PER_SECOND
    assert speed.bytes_written == 32 * 1024 * 1024
    assert speed.elapsed_ms == 1000


def test_speed_stalled_below_threshold(tmp_path: Path) -> None:
    service, _engine = _service(
        tmp_path,
        _StubClient(logs_path=_existing_logs_path(tmp_path)),
        probe=lambda _dir: SpeedProbe(bytes_written=2 * 1024 * 1024, elapsed_sec=4.0),
    )
    speed = service.speed()
    assert speed.verdict is DiskSpeedVerdict.STALLED
    assert speed.bytes_per_second < SPEED_STALLED_BYTES_PER_SECOND


def test_speed_state_dir_unknown(tmp_path: Path) -> None:
    """Путь из записи ``daemon status`` на машине не существует — отказ."""

    def no_dir(path: Path) -> tuple[int, int]:
        raise AssertionError("probe must not run for a missing state dir")

    service, _engine = _service(
        tmp_path,
        _StubClient(running=False),
        probe=no_dir,
        volume_space=lambda _p: (0, 0),
    )
    with pytest.raises(CodeError) as exc:
        service.speed()
    assert exc.value.body.code == "disk_speed.state_dir_unknown"


def test_speed_probe_failure(tmp_path: Path) -> None:
    def broken_probe(_dir: Path) -> SpeedProbe:
        raise PermissionError("denied")

    service, _engine = _service(
        tmp_path,
        _StubClient(running=False),
        probe=broken_probe,
        demo=True,  # каталог данных существует: путь найден, проба ломается
    )
    with pytest.raises(CodeError) as exc:
        service.speed()
    assert exc.value.body.code == "disk_speed.write_failed"
    assert exc.value.body.params.get("reason") == "PermissionError"


def test_speed_demo_falls_back_to_data_dir(tmp_path: Path) -> None:
    """В демо-режиме путь из записи не существует: проба идёт в каталоге данных."""
    seen: list[Path] = []

    def probe(directory: Path) -> SpeedProbe:
        seen.append(directory)
        return SpeedProbe(bytes_written=8 * 1024 * 1024, elapsed_sec=16.0)

    service, _engine = _service(tmp_path, _StubClient(running=False), probe=probe, demo=True)
    speed = service.speed()
    assert seen == [tmp_path / "data"]
    assert speed.verdict is DiskSpeedVerdict.STALLED
