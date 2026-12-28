"""Заголовок изменяющих запросов и отказ в обработке предварительных запросов CORS.

Требования: NFR-SEC-03, NFR-SEC-04.

Пункты 10.4.4: изменение без заголовка X-Sbx-Studio отклоняется; предварительный
запрос CORS не обрабатывается (CORS выключен). Порядок проверок — таблица 10.4.2:
cookie проверяется раньше заголовка, поэтому часть ожидаемых отказов даёт cookie.
"""

from __future__ import annotations

from collections.abc import Callable

from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.state import AppState

BOOTSTRAP = "b" * 43
PORT = 8123


def _make_session(client: TestClient) -> None:
    ticket = client.post(
        "/api/v1/auth/tickets",
        headers={STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP},
    ).json()["ticket"]
    response = client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    assert response.status_code == 204


STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE}


def test_post_without_state_header_rejected(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    _make_session(client)
    response = client.post("/api/v1/auth/logout")
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "auth.state_header_required"


def test_state_changing_methods_all_require_header(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    _make_session(client)
    # PATCH/PUT/DELETE тоже меняют состояние.
    patch = client.patch("/api/v1/settings", json={})
    assert patch.status_code == 403
    assert patch.json()["error"]["code"] == "auth.state_header_required"
    assert client.put("/api/v1/settings", json={}).status_code == 403
    assert client.delete("/api/v1/settings").status_code == 403


def test_cookie_checked_before_state_header(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    # Без cookie проверка заголовка не доходит: сначала отказ auth.required.
    response = client.post("/api/v1/auth/logout")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "auth.required"


def test_post_with_state_header_passes_header_check(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    _make_session(client)
    response = client.post("/api/v1/auth/logout", headers={STATE_HEADER: STATE_HEADER_VALUE})
    assert response.status_code == 204


def test_wrong_state_header_value_rejected(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    _make_session(client)
    response = client.post("/api/v1/auth/logout", headers={STATE_HEADER: "anything"})
    assert response.status_code == 403


def test_preflight_cors_not_processed(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    response = client.options(
        "/api/v1/system/status",
        headers={
            "Origin": "http://evil.example:80",
            "Access-Control-Request-Method": "POST",
            STATE_HEADER: STATE_HEADER_VALUE,
        },
    )
    # Предварительный запрос чужого источника отклоняется по Origin; заголовков CORS нет.
    assert response.status_code == 403
    assert "Access-Control-Allow-Origin" not in response.headers
    assert "Access-Control-Allow-Methods" not in response.headers


def test_no_cors_headers_on_any_response(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    response = client.get("/api/v1/system/status")
    assert "Access-Control-Allow-Origin" not in response.headers
    assert "Access-Control-Allow-Credentials" not in response.headers
