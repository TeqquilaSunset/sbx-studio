"""Автозапуск демона при старте ядра (T-3.6.1): сборка composition.startup.

Поддельный `sbx` стартует с остановленным демоном и поднимает его от команды
запуска — как настоящий CLI после перезагрузки машины.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any, cast

from sbx_studio.app.composition import compose
from sbx_studio.app.state import AppState
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import DaemonStatus
from sbx_studio.sbx.models import ClientVersion, ServerVersion, VersionInfo

BOOTSTRAP = "b" * 43


class _DaemonStub:
    """Заглушка SbxApi: демон остановлен, команда запуска его поднимает."""

    def __init__(self, *, state: str = "stopped") -> None:
        self.daemon_state = state
        self.start_calls = 0

    def version(self, *, on_output: Any = None) -> VersionInfo:
        return VersionInfo(
            client=ClientVersion(version="v0.57.0"),
            server=ServerVersion(state=self.daemon_state, version="v0.57.0"),
        )

    def daemon_status(self, *, on_output: Any = None) -> DaemonStatus:
        return DaemonStatus(raw=f"Status:  ● {self.daemon_state}", state=self.daemon_state)

    def daemon_start(self, *, detach: bool = True, on_output: Any = None) -> str:
        del detach
        self.start_calls += 1
        self.daemon_state = "running"
        return "Daemon started"

    def list_sandboxes(self, *, on_output: Any = None) -> list[Any]:
        raise AssertionError("pollers are not expected without subscribers")

    def cancel_active(self) -> int:
        return 0


def _daemon_starts(composition: Any) -> list[Any]:
    return [op for op in composition.engine.list(limit=50) if op.type == "system.daemon.start"]


async def test_startup_autostarts_stopped_daemon_once(make_state: Any, tmp_path: Path) -> None:
    """Демон остановлен: startup подает ровно одну операцию запуска, она завершается."""
    state: AppState = make_state()
    stub = _DaemonStub(state="stopped")
    composition = compose(state, sbx_api=cast(SbxApi, stub))

    await composition.startup()

    for _ in range(200):
        starts = _daemon_starts(composition)
        if starts:
            break
        await asyncio.sleep(0.02)
    assert len(starts) == 1

    done = await composition.engine.wait_terminal(starts[0].id, timeout=10.0)
    assert done.status.value == "succeeded"
    assert stub.start_calls == 1
    assert [step.id for step in done.steps] == ["command", "wait", "verify"]
    await composition.shutdown()
    # Остановка ядра не добавила новых операций запуска.
    assert len(_daemon_starts(composition)) == 1


async def test_startup_skips_autostart_when_daemon_is_running(make_state: Any) -> None:
    state: AppState = make_state()
    stub = _DaemonStub(state="running")
    composition = compose(state, sbx_api=cast(SbxApi, stub))

    await composition.startup()
    await asyncio.sleep(0.2)

    assert _daemon_starts(composition) == []
    assert stub.start_calls == 0
    await composition.shutdown()


async def test_startup_skips_autostart_in_demo(make_state: Any) -> None:
    """Демо-режим: автозапуска нет вовсе, даже с остановленным «демоном» записей."""
    state: AppState = make_state(demo=True)
    composition = compose(state)

    await composition.startup()
    await asyncio.sleep(0.2)

    assert _daemon_starts(composition) == []
    await composition.shutdown()


async def test_startup_skips_autostart_when_setting_is_off(make_state: Any, tmp_path: Path) -> None:
    state: AppState = make_state()
    state.settings.update(lambda s: setattr(s, "daemon_auto_start", False))
    stub = _DaemonStub(state="stopped")
    composition = compose(state, sbx_api=cast(SbxApi, stub))

    await composition.startup()
    await asyncio.sleep(0.2)

    assert _daemon_starts(composition) == []
    assert stub.start_calls == 0
    await composition.shutdown()
