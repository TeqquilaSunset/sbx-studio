"""Демо-режим и первый запуск: мастер в демо не открывается сам."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.composition import compose
from sbx_studio.app.state import AppState
from sbx_studio.onboarding.state import next_step, parse_state, steps_for_mode
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


async def test_demo_startup_marks_empty_onboarding_completed(
    make_state: Callable[..., AppState],
) -> None:
    state = make_state(demo=True)
    composition = compose(state)
    await composition.startup()
    try:
        restored = parse_state(state.settings.data.onboarding)
        assert restored.started is True
        assert restored.completed is True
        assert restored.completed_at is not None
        assert next_step(restored) is None
    finally:
        await composition.shutdown()


async def test_demo_startup_does_not_overwrite_existing_onboarding(
    make_state: Callable[..., AppState],
) -> None:
    state = make_state(demo=True)
    state.settings.update(
        lambda data: setattr(
            data,
            "onboarding",
            {
                "started": True,
                "completed": False,
                "completedAt": None,
                "steps": {"sbx": {"status": "done", "at": "2026-12-15T10:00:00.000Z"}},
            },
        )
    )
    composition = compose(state)
    await composition.startup()
    try:
        restored = parse_state(SettingsStore(state.settings.path).data.onboarding)
        assert restored.started is True
        assert restored.completed is False
        assert restored.steps["sbx"].status == "done"
        assert next_step(restored) == "install"
    finally:
        await composition.shutdown()


async def test_real_mode_startup_keeps_empty_onboarding(
    make_state: Callable[..., AppState],
) -> None:
    state = make_state()
    composition = compose(
        state,
        sbx_api=FakeSbx(RecordStore(FIXTURES)),
        network_ports=False,
    )
    await composition.startup()
    try:
        assert state.settings.data.onboarding == {}
    finally:
        await composition.shutdown()


async def test_demo_onboarding_route_works(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state(demo=True)
    composition = compose(state)
    await composition.startup()
    try:
        client = make_client(state, extra_routers=composition.routers)
        ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
        client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
        response = client.get("/api/v1/onboarding")
        assert response.status_code == 200
        body = response.json()
        assert body["state"]["completed"] is True
        assert body["nextStep"] is None
        # Чистая демо-установка — режим сотрудника (FR-APP-11, T-3.14.1)
        assert len(body["steps"]) == len(steps_for_mode(True))
    finally:
        await composition.shutdown()
