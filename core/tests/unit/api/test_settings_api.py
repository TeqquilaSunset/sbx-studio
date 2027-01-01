"""Точки `/api/v1/settings`: чтение и частичное атомарное обновление (T-1.2.4, FR-APP-02)."""

from __future__ import annotations

import json
from collections.abc import Callable

import pytest
from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.state import AppState
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
PATCH_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE}


@pytest.fixture
def client(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> TestClient:
    state = make_state()
    built = make_client(state)
    ticket = built.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    session = built.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    assert session.status_code == 204
    return built


def test_get_settings_defaults_in_camel_case(client: TestClient) -> None:
    response = client.get("/api/v1/settings")
    assert response.status_code == 200
    body = response.json()
    assert body["version"] == 1
    assert body["language"] == "auto"
    assert body["theme"] == "system"
    assert body["accent"] == "blue"
    assert body["libraries"] == []
    assert body["currentLibrary"] is None
    assert body["workspacesRoot"] is None
    assert body["serverPort"] == 0
    assert body["shell"] == {"autostart": False, "closeToTray": True}
    assert body["logging"] == {"level": "info", "retentionDays": 30, "maxOperations": 200}
    assert body["advancedMode"] is False
    assert body["proxyBypass"] == []
    # Чистая установка — режим сотрудника включён (FR-APP-11, T-3.14.1).
    assert body["simpleInterface"] is True
    assert body["demo"] is False
    assert body["approvalSystemNotifications"] is False


def test_patch_shell_updates_and_persists(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)

    response = client.patch(
        "/api/v1/settings",
        json={"shell": {"autostart": True, "closeToTray": False}},
        headers=PATCH_HEADERS,
    )
    assert response.status_code == 200
    assert response.json()["shell"] == {"autostart": True, "closeToTray": False}
    raw = json.loads(state.settings.path.read_text(encoding="utf-8"))
    assert raw["shell"] == {"autostart": True, "closeToTray": False}
    # Остальные настройки не тронуты.
    assert response.json()["theme"] == "system"

    # Частичное тело оболочки дополняется значением по умолчанию.
    partial = client.patch(
        "/api/v1/settings",
        json={"shell": {"autostart": False}},
        headers=PATCH_HEADERS,
    )
    assert partial.status_code == 200
    assert partial.json()["shell"] == {"autostart": False, "closeToTray": True}


def test_patch_shell_rejects_invalid_shape(client: TestClient) -> None:
    unknown_field = client.patch(
        "/api/v1/settings",
        json={"shell": {"autostart": True, "extra": 1}},
        headers=PATCH_HEADERS,
    )
    assert unknown_field.status_code == 400
    assert unknown_field.json()["error"]["code"] == "request.invalid"

    wrong_type = client.patch(
        "/api/v1/settings",
        json={"shell": {"autostart": "maybe"}},
        headers=PATCH_HEADERS,
    )
    assert wrong_type.status_code == 400
    assert wrong_type.json()["error"]["code"] == "request.invalid"


def test_patch_updates_single_field(client: TestClient) -> None:
    response = client.patch("/api/v1/settings", json={"theme": "dark"}, headers=PATCH_HEADERS)
    assert response.status_code == 200
    body = response.json()
    assert body["theme"] == "dark"
    assert body["accent"] == "blue"  # остальные поля не тронуты


def test_patch_is_persisted_to_file(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)

    response = client.patch("/api/v1/settings", json={"serverPort": 8123}, headers=PATCH_HEADERS)
    assert response.status_code == 200
    raw = json.loads(state.settings.path.read_text(encoding="utf-8"))
    assert raw["serverPort"] == 8123
    # Повторное чтение магазина видит то же значение: запись атомарна и завершена.
    assert SettingsStore(state.settings.path).data.server_port == 8123


def test_patch_proxy_bypass_persisted(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    """Обход прокси для запросов приложения (T-3.14.17): хранится в settings.json и отдаётся API."""
    state = make_state()
    client = make_client(state)
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)

    response = client.patch(
        "/api/v1/settings",
        json={"proxyBypass": ["nexus.corp.example", "*.corp.example", "10.0.0.0/8"]},
        headers=PATCH_HEADERS,
    )
    assert response.status_code == 200
    assert response.json()["proxyBypass"] == [
        "nexus.corp.example",
        "*.corp.example",
        "10.0.0.0/8",
    ]
    raw = json.loads(state.settings.path.read_text(encoding="utf-8"))
    assert raw["proxyBypass"] == ["nexus.corp.example", "*.corp.example", "10.0.0.0/8"]
    assert SettingsStore(state.settings.path).data.proxy_bypass == [
        "nexus.corp.example",
        "*.corp.example",
        "10.0.0.0/8",
    ]
    # Чтение отдаёт то же поле; остальные настройки не тронуты.
    assert client.get("/api/v1/settings").json()["proxyBypass"] == [
        "nexus.corp.example",
        "*.corp.example",
        "10.0.0.0/8",
    ]
    assert client.get("/api/v1/settings").json()["theme"] == "system"


def test_patch_approval_system_notifications_persisted(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)

    response = client.patch(
        "/api/v1/settings",
        json={"approvalSystemNotifications": True},
        headers=PATCH_HEADERS,
    )
    assert response.status_code == 200
    assert response.json()["approvalSystemNotifications"] is True
    # Остальные поля не тронуты.
    assert response.json()["daemonAutoStart"] is True
    raw = json.loads(state.settings.path.read_text(encoding="utf-8"))
    assert raw["approvalSystemNotifications"] is True


def test_patch_simple_interface_persisted(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    """Режим сотрудника (FR-APP-11): чистая установка включает его, значение хранится."""
    state = make_state()
    client = make_client(state)
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)

    # Чистая установка — режим сотрудника включён (T-3.14.1).
    assert client.get("/api/v1/settings", headers=STATE_HEADERS).json()["simpleInterface"] is True

    response = client.patch(
        "/api/v1/settings", json={"simpleInterface": False}, headers=PATCH_HEADERS
    )
    assert response.status_code == 200
    assert response.json()["simpleInterface"] is False
    # Опасный «Расширенный режим» — другая настройка и не меняется.
    assert response.json()["advancedMode"] is False
    raw = json.loads(state.settings.path.read_text(encoding="utf-8"))
    assert raw["simpleInterface"] is False
    assert SettingsStore(state.settings.path).data.simple_interface is False

    back = client.patch("/api/v1/settings", json={"simpleInterface": True}, headers=PATCH_HEADERS)
    assert back.status_code == 200
    assert SettingsStore(state.settings.path).data.simple_interface is True

    # Неверный тип отвергается, файл остаётся прежним (строки «yes»/«no» Pydantic
    # понимает как логическое значение — поэтому здесь неподходящее слово).
    rejected = client.patch(
        "/api/v1/settings", json={"simpleInterface": "maybe"}, headers=PATCH_HEADERS
    )
    assert rejected.status_code == 400
    assert SettingsStore(state.settings.path).data.simple_interface is True


def test_patch_server_password_store_persisted(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    """Место пароля сервера агента (FR-PRF-06, T-3.11.14): общая настройка на все профили."""
    state = make_state()
    client = make_client(state)
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)

    read = client.get("/api/v1/settings", headers=STATE_HEADERS)
    assert read.status_code == 200
    assert read.json()["serverPasswordStore"] == "keyring"

    response = client.patch(
        "/api/v1/settings", json={"serverPasswordStore": "file"}, headers=PATCH_HEADERS
    )
    assert response.status_code == 200
    assert response.json()["serverPasswordStore"] == "file"
    raw = json.loads(state.settings.path.read_text(encoding="utf-8"))
    assert raw["serverPasswordStore"] == "file"
    assert SettingsStore(state.settings.path).data.server_password_store == "file"

    # Неизвестное место отвергается проверкой тела запроса, файл остаётся прежним.
    rejected = client.patch(
        "/api/v1/settings", json={"serverPasswordStore": "usb-token"}, headers=PATCH_HEADERS
    )
    assert rejected.status_code == 400
    assert rejected.json()["error"]["code"] == "request.invalid"
    assert SettingsStore(state.settings.path).data.server_password_store == "file"


def test_patch_port_applies_on_next_start_note(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)

    client.patch("/api/v1/settings", json={"serverPort": 8451}, headers=PATCH_HEADERS)
    # Порт службы не меняется на лету: применяется при следующем запуске (5.4).
    assert state.port == PORT


def test_patch_invalid_value_rejected_and_file_untouched(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    settings_file = state.settings.path
    existed_before = settings_file.exists()

    response = client.patch("/api/v1/settings", json={"serverPort": 90000}, headers=PATCH_HEADERS)
    assert response.status_code == 400
    error = response.json()["error"]
    # Диапазон порта проверяется уже на границе запроса (SettingsPatch).
    assert error["code"] == "request.invalid"
    assert error["details"][0]["key"] == "serverPort"
    # Файл не появился и не изменился: проверка и запись атомарны (NFR-REL-02).
    assert settings_file.exists() is existed_before
    # В памяти магазина значение тоже не изменилось.
    assert SettingsStore(settings_file).data.server_port == 0


def test_patch_unknown_field_rejected(client: TestClient) -> None:
    response = client.patch("/api/v1/settings", json={"noSuchField": 1}, headers=PATCH_HEADERS)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "request.invalid"


def test_patch_libraries_and_current_library(client: TestClient) -> None:
    libraries = [
        {"id": "lib-0123abcd", "name": "Главная", "path": "D:/libs/main"},
        {"id": "lib-deadbeef", "name": "Рабочая", "path": "D:/libs/work"},
    ]
    response = client.patch(
        "/api/v1/settings", json={"libraries": libraries}, headers=PATCH_HEADERS
    )
    assert response.status_code == 200
    body = response.json()
    assert [item["id"] for item in body["libraries"]] == ["lib-0123abcd", "lib-deadbeef"]
    # Текущая библиотека — первая из списка (нормализация SettingsStore).
    assert body["currentLibrary"] == "lib-0123abcd"

    # Ссылка на неизвестную библиотеку нормализуется к первой.
    fix = client.patch(
        "/api/v1/settings", json={"currentLibrary": "lib-00000000"}, headers=PATCH_HEADERS
    )
    assert fix.json()["currentLibrary"] == "lib-0123abcd"


def test_patch_invalid_library_shape_rejected(client: TestClient) -> None:
    response = client.patch(
        "/api/v1/settings",
        json={"libraries": [{"id": "not-an-id", "name": "", "path": ""}]},
        headers=PATCH_HEADERS,
    )
    assert response.status_code == 400


def test_patch_requires_state_header_and_session(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    # PATCH без сеанса: отказ по cookie раньше заголовка (таблица 10.4.2).
    assert client.patch("/api/v1/settings", json={}).status_code == 401
    assert client.get("/api/v1/settings").status_code == 401
