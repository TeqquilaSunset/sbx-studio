"""PATCH /api/v1/settings: поле hiddenHosts читается и пишется (FR-NET-06)."""

from __future__ import annotations

from collections.abc import Callable

from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.state import AppState
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
PATCH_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE}


def test_hidden_hosts_round_trip(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)

    assert client.get("/api/v1/settings").json()["hiddenHosts"] == []
    response = client.patch(
        "/api/v1/settings",
        json={"hiddenHosts": ["noise.example", "api.example:443"]},
        headers=PATCH_HEADERS,
    )

    assert response.status_code == 200
    assert response.json()["hiddenHosts"] == ["noise.example", "api.example:443"]
    assert state.settings.data.hidden_hosts == ["noise.example", "api.example:443"]
    assert SettingsStore(state.settings.path).data.hidden_hosts == [
        "noise.example",
        "api.example:443",
    ]
