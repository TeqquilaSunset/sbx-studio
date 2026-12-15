"""Часть композиции входа (FR-ONB-04): маршруты в сборке и остановка без сирот."""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from pathlib import Path

from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.composition import compose
from sbx_studio.app.state import AppState
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore

BOOTSTRAP = "b" * 43
FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"
HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


def _session(client: TestClient) -> None:
    ticket = client.post("/api/v1/auth/tickets", headers=HEADERS).json()["ticket"]
    response = client.post(
        "/api/v1/auth/session",
        json={"ticket": ticket},
        headers={STATE_HEADER: STATE_HEADER_VALUE},
    )
    assert response.status_code == 204


async def test_compose_mounts_login_routes_and_shutdown_cancels_session(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    """В демо маршруты входа подключены, а остановка ядра закрывает активную сессию."""
    state = make_state(demo=True)
    composition = compose(state, sbx_api=FakeSbx(RecordStore(FIXTURES)))
    client = make_client(state, extra_routers=composition.routers)
    _session(client)

    paths = client.get("/api/v1/openapi.json").json()["paths"]
    assert "/api/v1/system/login" in paths
    assert "/api/v1/system/login/{session_id}" in paths
    assert "/api/v1/system/login/{session_id}/input" in paths
    assert "/api/v1/system/login/{session_id}/resize" in paths
    assert "/api/v1/system/login/{session_id}/cancel" in paths

    started = client.post("/api/v1/system/login", headers={STATE_HEADER: STATE_HEADER_VALUE})
    assert started.status_code == 202
    assert started.json()["status"] == "pending"

    await composition.shutdown()

    current = client.get("/api/v1/system/login", headers={STATE_HEADER: STATE_HEADER_VALUE}).json()
    assert current["status"] == "cancelled"
    # Поток демо-проигрывания завершён: сирот не остаётся.
    assert wait_until(lambda: not any(t.name == "demo-login" for t in threading.enumerate()))


def wait_until(predicate: Callable[[], bool], timeout: float = 3.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return False
