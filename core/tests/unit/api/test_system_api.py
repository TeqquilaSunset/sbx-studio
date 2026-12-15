"""Точки `/api/v1/system/*`: состояние ядра и остановка (T-1.2.4, FR-APP-04)."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.api.system import SbxInfo
from sbx_studio.app.state import AppState
from sbx_studio.shared.text import Localized

BOOTSTRAP = "b" * 43
PORT = 8123
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


class FakeSbxProvider:
    """Подставной провайдер сведений о sbx — стык пакета sbx на интеграции."""

    def __init__(self, info: SbxInfo | None, warning: Localized | None = None) -> None:
        self.info = info
        self._warning = warning

    @property
    def warning(self) -> Localized | None:
        return self._warning

    def sbx_info(self) -> SbxInfo | None:
        return self.info


@pytest.fixture
def client_factory(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> Callable[..., TestClient]:
    def factory(**kwargs: Any) -> TestClient:
        state = make_state(**kwargs)
        built = make_client(state)
        return built

    return factory


def test_status_without_provider_has_null_sbx(client_factory: Callable[..., TestClient]) -> None:
    client = client_factory()
    response = client.get("/api/v1/system/status")
    assert response.status_code == 401  # cookie обязательна
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)

    status = client.get("/api/v1/system/status").json()
    assert status["version"] == "0.1.0.dev0"
    assert status["demo"] is False
    assert isinstance(status["pid"], int)
    assert status["port"] == PORT
    assert status["startedAt"].endswith("Z")
    assert status["sbx"] is None
    assert status["warning"] is None
    assert status["devOrigin"] is None


def test_status_includes_sbx_info_from_provider(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    state.sbx_provider = FakeSbxProvider(
        SbxInfo(client_version="1.2.3", server_version="1.2.4", daemon_state="running")
    )
    client = make_client(state)

    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    status = client.get("/api/v1/system/status").json()
    assert status["sbx"] == {
        "clientVersion": "1.2.3",
        "serverVersion": "1.2.4",
        "daemonState": "running",
    }


def test_status_provider_failure_means_null(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    state.sbx_provider = FakeSbxProvider(None, warning=Localized(code="sbx.not_found"))
    client = make_client(state)

    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    status = client.get("/api/v1/system/status").json()
    assert status["sbx"] is None
    assert status["warning"]["code"] == "sbx.not_found"


def test_status_reflects_demo_from_settings(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    state.settings.replace(state.settings.data.model_copy(update={"demo": True}))
    client = make_client(state)

    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    assert client.get("/api/v1/system/status").json()["demo"] is True


def test_status_reflects_dev_origin(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state(dev_origin="http://localhost:5173")
    client = make_client(state)

    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    assert client.get("/api/v1/system/status").json()["devOrigin"] == "http://localhost:5173"


def test_exit_requires_bootstrap_and_calls_hook(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    calls: list[bool] = []
    state.attach_exit_hook(lambda: calls.append(True))
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)

    # Без пропуска запуска остановка недоступна (10.3.3).
    denied = client.post("/api/v1/system/exit", headers={STATE_HEADER: STATE_HEADER_VALUE})
    assert denied.status_code == 401
    assert denied.json()["error"]["code"] == "auth.bootstrap_invalid"
    assert calls == []

    ok = client.post("/api/v1/system/exit", headers=STATE_HEADERS)
    assert ok.status_code == 202
    assert ok.json() == {}
    # Крюк остановки вызван после отправки ответа (фоновая задача).
    assert calls == [True]


def test_exit_needs_neither_session_nor_state_header(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    """Пусковая команда и оболочка останавливают ядро по одному пропуску запуска (10.3.4)."""
    state = make_state()
    client = make_client(state)
    calls: list[bool] = []
    state.attach_exit_hook(lambda: calls.append(True))
    response = client.post("/api/v1/system/exit", headers={BOOTSTRAP_HEADER: BOOTSTRAP})
    assert response.status_code == 202
    assert calls == [True]

    wrong = client.post("/api/v1/system/exit", headers={BOOTSTRAP_HEADER: "x" * 43})
    assert wrong.status_code == 401
    assert wrong.json()["error"]["code"] == "auth.bootstrap_invalid"


def test_ticket_issue_needs_only_bootstrap(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    response = client.post("/api/v1/auth/tickets", headers={BOOTSTRAP_HEADER: BOOTSTRAP})
    assert response.status_code == 200
    assert response.json()["ticket"]
