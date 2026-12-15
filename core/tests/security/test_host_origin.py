"""Проверка Host и Origin: защита от подмены DNS и межсайтовых запросов.

Пункты 10.4.4: запрос с чужим Host и с чужим Origin отклоняется; адрес
разработки допускается только с флагом --dev-origin (10.4.2).
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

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
