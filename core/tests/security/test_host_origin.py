"""Проверка Host и Origin: защита от подмены DNS и межсайтовых запросов (NFR-SEC-03).

Пункты 10.4.4: запрос с чужим Host и с чужим Origin отклоняется; адрес
разработки допускается только с флагом --dev-origin (10.4.2).
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any

import pytest
from fastapi.testclient import TestClient

from sbx_studio.app.state import AppState

BOOTSTRAP = "b" * 43
PORT = 8123


def _status(client: TestClient, **headers: str) -> Any:
    return client.get("/api/v1/system/status", headers=headers)


def test_wrong_host_rejected(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    # Подмена DNS: чужое имя хоста.
    response = client.get("/api/v1/system/status", headers={"Host": f"evil.example:{PORT}"})
    assert response.status_code == 421
    assert response.json()["error"]["code"] == "auth.host_not_allowed"


def test_wrong_port_host_rejected(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    response = client.get("/api/v1/system/status", headers={"Host": "127.0.0.1:9999"})
    assert response.status_code == 421


def test_localhost_and_loopback_hosts_accepted(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    # Host совпадает с портом службы: проверка пройдена, дальше отказ только за cookie.
    for host in (f"127.0.0.1:{PORT}", f"localhost:{PORT}"):
        response = _status(client, Host=host)
        assert response.status_code == 401, host
        assert response.json()["error"]["code"] == "auth.required"


def test_missing_host_rejected(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    response = client.get("/api/v1/system/status", headers={"Host": ""})
    assert response.status_code == 421


def test_foreign_origin_rejected(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    response = _status(client, Origin="http://evil.example:80")
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "auth.origin_not_allowed"


def test_null_origin_rejected(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    response = _status(client, Origin="null")
    assert response.status_code == 403


@pytest.mark.parametrize(
    "origin",
    [
        "http://127.0.0.1:99999",
        "http://127.0.0.1:999999999999999999999999",
        "http://127.0.0.1:notaport",
        "http://[::1",
        "http://127.0.0.1:8123/path",
        "http://user@127.0.0.1:8123",
        "http://127.0.0.1:",
    ],
)
def test_malformed_origin_rejected_as_foreign(
    make_state: Callable[..., AppState],
    make_client: Callable[..., TestClient],
    origin: str,
) -> None:
    """Неполный или некорректный Origin — тот же 403, что у чужого, без исключения."""
    state = make_state()
    client = make_client(state)
    response = _status(client, Origin=origin)
    assert response.status_code == 403, origin
    assert response.json()["error"]["code"] == "auth.origin_not_allowed"


@pytest.mark.parametrize(
    "host",
    [
        "127.0.0.1:99999",
        "127.0.0.1:notaport",
        "127.0.0.1:",
        "[::1",
        "127.0.0.1:8123:9",
        "bad host:8123",
        "[127.0.0.1]:8123",
        "",
    ],
)
def test_malformed_host_rejected_as_foreign(
    make_state: Callable[..., AppState],
    make_client: Callable[..., TestClient],
    host: str,
) -> None:
    """Неполный или некорректный Host — тот же 421, что у чужого, без исключения."""
    state = make_state()
    client = make_client(state)
    response = client.get("/api/v1/system/status", headers={"Host": host})
    assert response.status_code == 421, host
    assert response.json()["error"]["code"] == "auth.host_not_allowed"


def test_long_rejected_headers_logged_as_one_short_line(
    make_state: Callable[..., AppState],
    make_client: Callable[..., TestClient],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Длинные Origin и Host не попадают в журнал и technical целиком."""
    state = make_state()
    client = make_client(state)
    long_tail = "x" * 5000
    with caplog.at_level(logging.WARNING, logger="sbx_studio.api.security"):
        origin_response = _status(client, Origin=f"http://evil.example/{long_tail}")
        host_response = client.get(
            "/api/v1/system/status", headers={"Host": f"evil.{long_tail}:8123"}
        )
    assert origin_response.status_code == 403
    assert host_response.status_code == 421
    for response in (origin_response, host_response):
        technical = response.json()["error"]["technical"]
        assert "\n" not in technical
        assert len(technical) < 300
        assert "x" * 100 not in technical
        assert "chars" in technical
    records = [r for r in caplog.records if r.name == "sbx_studio.api.security"]
    assert len(records) == 2
    for record in records:
        message = record.getMessage()
        assert "\n" not in message
        assert len(message) < 300
        assert "x" * 100 not in message


def test_same_origin_accepted(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    for origin in (f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}"):
        response = _status(client, Origin=origin)
        assert response.status_code == 401, origin
        assert response.json()["error"]["code"] == "auth.required"


def test_dev_origin_allows_its_address_only(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    dev_origin = "http://localhost:5173"
    state = make_state(dev_origin=dev_origin)
    client = make_client(state)

    # Источник разработки разрешён (10.3.5).
    ok = _status(client, Origin=dev_origin)
    assert ok.status_code == 401
    assert ok.json()["error"]["code"] == "auth.required"

    # Другой источник разработки — нет.
    rejected = _status(client, Origin="http://localhost:5174")
    assert rejected.status_code == 403

    # Хост источника разработки тоже принимается (Vite проксирует запросы).
    host_ok = client.get("/api/v1/system/status", headers={"Host": "localhost:5173"})
    assert host_ok.status_code == 401
    host_rejected = client.get("/api/v1/system/status", headers={"Host": "localhost:5174"})
    assert host_rejected.status_code == 421


def test_default_policy_has_no_dev_origin(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    # Без флага --dev-origin адрес разработки не разрешён.
    state = make_state()
    client = make_client(state)
    response = _status(client, Origin="http://localhost:5173")
    assert response.status_code == 403


def test_header_check_order_host_before_origin(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    # Чужой Host и чужой Origin: первым отвечает отказ по Host (таблица 10.4.2).
    response = client.get(
        "/api/v1/system/status",
        headers={"Host": "evil.example:1", "Origin": "http://evil.example:1"},
    )
    assert response.status_code == 421
