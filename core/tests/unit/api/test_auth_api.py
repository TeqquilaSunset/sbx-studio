"""Точки входа: `/api/v1/auth/*` на TestClient без настоящей службы (T-1.2.3)."""

from __future__ import annotations

from collections.abc import Callable

import pytest
from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.state import AppState

BOOTSTRAP = "b" * 43
PORT = 8123
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


@pytest.fixture
def client(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> TestClient:
    state = make_state()
    return make_client(state)


def test_full_ticket_exchange_flow(client: TestClient) -> None:
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]

    exchange = client.post(
        "/api/v1/auth/session", json={"ticket": ticket}, headers={STATE_HEADER: STATE_HEADER_VALUE}
    )
    assert exchange.status_code == 204
    assert client.cookies.get("sbx_studio_session")

    info = client.get("/api/v1/auth/session")
    assert info.status_code == 200
    assert info.json()["authenticated"] is True

    logout = client.post("/api/v1/auth/logout", headers={STATE_HEADER: STATE_HEADER_VALUE})
    assert logout.status_code == 204
    assert client.get("/api/v1/auth/session").status_code == 401


def test_exchange_validates_body(client: TestClient) -> None:
    # Тело без билета и неизвестные поля отклоняются проверкой запроса (10.9).
    empty = client.post("/api/v1/auth/session", json={}, headers=STATE_HEADERS)
    assert empty.status_code == 400
    assert empty.json()["error"]["code"] == "request.invalid"

    extra = client.post(
        "/api/v1/auth/session",
        json={"ticket": "t", "extra": 1},
        headers=STATE_HEADERS,
    )
    assert extra.status_code == 400


def test_exchange_accepts_camel_case_only_ticket_field(client: TestClient) -> None:
    response = client.post(
        "/api/v1/auth/session", json={"ticket": "missing-ticket"}, headers=STATE_HEADERS
    )
    assert response.status_code == 401


def test_issue_ticket_shape(client: TestClient) -> None:
    response = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS)
    body = response.json()
    assert set(body) == {"ticket", "ticketTtlSec"}
    assert body["ticketTtlSec"] == 60
