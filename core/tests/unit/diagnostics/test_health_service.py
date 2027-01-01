"""Служба здоровья: кеш (NFR-PERF-07), single-flight, таймаут провайдера, сбой источника."""

from __future__ import annotations

import asyncio
import time
from dataclasses import replace
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.diagnostics.health import (
    CheckProvider,
    CheckStatus,
    EnvironmentHealth,
    HealthCheck,
    HealthDeps,
    HealthService,
    RegistryOutcome,
    _Compute,
)
from sbx_studio.library.service import LibraryService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import MASK, SecretScrubber
from sbx_studio.shared.text import Localized
from sbx_studio.store.settings import SettingsStore

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def _deps(tmp_path: Path, *, client: SbxApi | None = None) -> HealthDeps:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    if not (tmp_path / "lib" / "library.yaml").exists():
        library.create_library(tmp_path / "lib")
    return HealthDeps(
        library=library,
        data_dir=tmp_path,
        client=client,
        disk_usage=lambda _path: (10, 1, 8),
        which=lambda _name: None,
    )


def _provider(
    calls: dict[str, int],
    *,
    delay: float = 0.0,
    error: Exception | None = None,
    status: CheckStatus = "ok",
) -> CheckProvider:
    async def provider(ctx: _Compute) -> HealthCheck:
        del ctx
        calls["n"] += 1
        if delay:
            await asyncio.sleep(delay)
        if error is not None:
            raise error
        return HealthCheck(
            id="",
            status=status,
            detail=Localized(code="health.detail.service_test"),
            problem=None,
            action=None,
            diagnose_id=None,
        )

    return provider


async def test_health_without_client_reports_sbx_null(tmp_path: Path) -> None:
    service = HealthService(_deps(tmp_path))
    report = await service.health()
    assert isinstance(report, EnvironmentHealth)
    assert report.cached is False
    assert report.sbx is None
    ids = [check.id for check in report.checks]
    # log_level добавлен в конец (T-3.6.4), company-profile — тоже (T-3.14.18)
    assert ids[0] == "sbx-path" and len(ids) == 23
    assert ids[-2:] == ["log_level", "company-profile"]
    total = report.summary.ok + report.summary.warn + report.summary.fail
    assert total + report.summary.unknown + report.summary.skipped == len(report.checks)


async def test_health_uses_fake_records(tmp_path: Path) -> None:
    service = HealthService(_deps(tmp_path, client=FakeSbx(RecordStore(FIXTURES))))
    report = await service.health()
    assert report.sbx is not None
    assert report.sbx.found is True
    assert report.sbx.client_version == "v0.56.0"
    assert report.sbx.verified is True
    by_id = {check.id: check for check in report.checks}
    assert by_id["daemon"].status == "ok"
    assert by_id["auth"].status == "ok"
    assert by_id["builder"].status == "unknown"


async def test_sync_provider_does_not_block_the_event_loop(tmp_path: Path) -> None:
    """Блокирующее чтение в синхронном провайдере не останавливает цикл (10.3.1)."""
    stop = asyncio.Event()
    ticks = 0

    def blocking(ctx: _Compute) -> HealthCheck:
        del ctx
        time.sleep(0.3)
        return HealthCheck(
            id="",
            status="ok",
            detail=Localized(code="health.detail.service_test"),
            problem=None,
            action=None,
            diagnose_id=None,
        )

    async def tick() -> None:
        nonlocal ticks
        while not stop.is_set():
            await asyncio.sleep(0.01)
            ticks += 1

    service = HealthService(_deps(tmp_path), providers=[("slow", blocking)])
    ticker = asyncio.ensure_future(tick())
    try:
        await service.health()
    finally:
        stop.set()
        await ticker
    assert ticks >= 10  # 0,3 с блокировки в потоке — около 30 тактов цикла


async def test_daemon_log_tail_ends_at_watch_counter(tmp_path: Path) -> None:
    """Хвост журнала оконечен счётчиком слежения: события продолжают его номера."""
    counter_calls: list[int] = []

    def tail_counter(count: int) -> int:
        counter_calls.append(count)
        return 100 - count + 1

    service = HealthService(
        _deps(tmp_path, client=FakeSbx(RecordStore(FIXTURES))),
        tail_counter=tail_counter,
    )
    tail = service.daemon_log_tail(3)
    assert counter_calls == [3]
    assert tail.first_line == 98
    assert [line.n for line in tail.lines][-1] == 100


async def test_cache_returns_cached_until_ttl(tmp_path: Path) -> None:
    ticks = [100.0]
    calls: dict[str, int] = {"n": 0}
    service = HealthService(
        _deps(tmp_path),
        providers=[("custom", _provider(calls))],
        ttl_sec=50.0,
        clock=lambda: ticks[0],
    )
    first = await service.health()
    assert calls["n"] == 1 and first.cached is False
    ticks[0] += 10  # меньше TTL
    second = await service.health()
    assert second.cached is True and calls["n"] == 1
    ticks[0] += 60  # TTL истёк
    third = await service.health()
    assert third.cached is False and calls["n"] == 2


async def test_single_flight_shared_computation(tmp_path: Path) -> None:
    calls: dict[str, int] = {"n": 0}
    service = HealthService(
        _deps(tmp_path),
        providers=[("custom", _provider(calls, delay=0.1))],
        ttl_sec=50.0,
    )
    first, second = await asyncio.gather(service.health(), service.health())
    assert calls["n"] == 1
    assert first.checked_at == second.checked_at


async def test_refresh_forces_network_computation(tmp_path: Path) -> None:
    seen: list[bool] = []

    async def provider(ctx: _Compute) -> HealthCheck:
        seen.append(ctx.network)
        return HealthCheck(
            id="",
            status="ok",
            detail=Localized(code="health.detail.service_test"),
            problem=None,
            action=None,
            diagnose_id=None,
        )

    ticks = [0.0]
    service = HealthService(
        _deps(tmp_path), providers=[("custom", provider)], ttl_sec=50.0, clock=lambda: ticks[0]
    )
    await service.health()
    refreshed = await service.refresh()
    assert seen == [False, True]
    assert refreshed.cached is False
    ticks[0] += 1
    cached = await service.health()
    assert cached.cached is True


async def test_provider_failure_does_not_break_report(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sbx_studio.diagnostics import health as health_module

    monkeypatch.setattr(health_module, "PROVIDER_TIMEOUT_SEC", 0.05)
    calls: dict[str, int] = {"n": 0}
    service = HealthService(
        _deps(tmp_path),
        providers=[
            ("broken", _provider(calls, error=ValueError("boom"))),
            ("hung", _provider(calls, delay=0.5)),
            ("fine", _provider(calls)),
        ],
        ttl_sec=50.0,
    )
    report = await service.health()
    by_id = {check.id: check for check in report.checks}
    assert by_id["broken"].status == "unknown"
    assert by_id["broken"].detail.params == {"reason": "ValueError"}
    assert by_id["hung"].status == "unknown"
    assert by_id["hung"].detail.params == {"reason": "timeout"}
    assert by_id["fine"].status == "ok"
    assert report.summary.unknown == 2


def test_diagnose_from_records_and_cached(tmp_path: Path) -> None:
    service = HealthService(_deps(tmp_path, client=FakeSbx(RecordStore(FIXTURES))))
    report = service.diagnose()
    assert len(report.checks) == 21
    assert report.summary.model_dump(by_alias=True) == {"pass": 18, "warn": 0, "fail": 0, "skip": 3}
    assert report.checks[0].id == "cli-binary"
    assert report.checked_at.tzinfo is not None


def test_diagnose_requires_client(tmp_path: Path) -> None:
    service = HealthService(_deps(tmp_path))
    with pytest.raises(CodeError) as exc:
        service.diagnose()
    assert exc.value.body.code == "diagnose.unavailable"


def test_daemon_tail_limits_and_availability(tmp_path: Path) -> None:
    service = HealthService(_deps(tmp_path, client=FakeSbx(RecordStore(FIXTURES))))
    tail = service.daemon_log_tail(5)
    assert [line.n for line in tail.lines] == [1, 2, 3, 4, 5]
    assert tail.truncated is True
    big = service.daemon_log_tail(10_000)
    assert len(big.lines) == 20 and big.truncated is False
    assert service.daemon_log_tail(None).first_line == 1

    empty = HealthService(_deps(tmp_path))
    with pytest.raises(CodeError) as exc:
        empty.daemon_log_tail(10)
    assert exc.value.body.code == "daemon_logs.unavailable"


def test_daemon_log_tail_hides_basic_authorization(tmp_path: Path) -> None:
    class _SecretLogs:
        def daemon_logs(self, limit: int = 100, *, on_output: Any = None) -> list[str]:
            del limit, on_output
            return ["Authorization: Basic dXNlcjpwYXNz", "plain line"]

    service = HealthService(
        _deps(tmp_path, client=cast(SbxApi, _SecretLogs())),
        scrubber=SecretScrubber(),
    )
    tail = service.daemon_log_tail(10)

    assert [line.text for line in tail.lines] == [
        f"Authorization: Basic {MASK}",
        "plain line",
    ]
    assert "dXNlcjpwYXNz" not in tail.model_dump_json(by_alias=True)


# --- проба пути к реестру (пакет 3.6, FR-SET-04) ---------------------------------


def test_probe_registry_returns_outcome_from_port(tmp_path: Path) -> None:
    async def probe() -> RegistryOutcome:
        return RegistryOutcome(status="ok", http_status=401)

    deps = replace(_deps(tmp_path), registry_probe=probe)
    service = HealthService(deps)

    outcome = asyncio.run(service.probe_registry())

    assert outcome is not None
    assert outcome.status == "ok"
    assert outcome.http_status == 401


def test_probe_registry_transport_error_is_network(tmp_path: Path) -> None:
    async def probe() -> RegistryOutcome:
        raise RuntimeError("dns is broken")

    deps = replace(_deps(tmp_path), registry_probe=probe)
    service = HealthService(deps)

    outcome = asyncio.run(service.probe_registry())
    assert outcome is not None and outcome.status == "network"


def test_probe_registry_without_port_is_none(tmp_path: Path) -> None:
    service = HealthService(_deps(tmp_path))

    assert asyncio.run(service.probe_registry()) is None
