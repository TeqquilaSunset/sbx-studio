"""Каркас API: раздача интерфейса, OpenAPI, подключение чужих маршрутов (T-1.2.4)."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

from fastapi import APIRouter
from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.state import AppState

BOOTSTRAP = "b" * 43
PORT = 8123
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


def _session(client: TestClient) -> None:
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    response = client.post(
        "/api/v1/auth/session", json={"ticket": ticket}, headers={STATE_HEADER: STATE_HEADER_VALUE}
    )
    assert response.status_code == 204


def test_ui_missing_returns_503_with_code(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    response = client.get("/")
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "system.ui_missing"
    # Неизвестные API-пути отвечают конвертом ошибки, а не страницей интерфейса;
    # проверка cookie идёт раньше маршрутизации, поэтому сначала сеанс.
    _session(client)
    api_missing = client.get("/api/v1/nowhere")
    assert api_missing.status_code == 404
    # Единый код для ответов самого сервера: request.not_found (api/errors).
    assert api_missing.json()["error"]["code"] == "request.not_found"


def test_ui_serves_index_and_files_with_spa_fallback(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient], tmp_path: Path
) -> None:
    webui = tmp_path / "webui"
    webui.mkdir()
    (webui / "index.html").write_text("<html>entry</html>", encoding="utf-8")
    (webui / "assets").mkdir()
    (webui / "assets" / "app.js").write_text("console.log(1)", encoding="utf-8")
    state = make_state(webui_dir=webui)
    client = make_client(state)

    assert client.get("/").text == "<html>entry</html>"
    assert client.get("/assets/app.js").status_code == 200
    # Маршрут интерфейса без файла отдаёт index.html (одностраничное приложение).
    spa = client.get("/settings/page")
    assert spa.status_code == 200
    assert spa.text == "<html>entry</html>"


def test_ui_path_traversal_is_not_served(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient], tmp_path: Path
) -> None:
    webui = tmp_path / "webui"
    webui.mkdir()
    (webui / "index.html").write_text("<html>entry</html>", encoding="utf-8")
    secret_file = tmp_path / "secret.txt"
    secret_file.write_text("top secret", encoding="utf-8")
    state = make_state(webui_dir=webui)
    client = make_client(state)

    response = client.get("/../secret.txt")
    # Выход за каталог интерфейса не отдаёт чужие файлы: сработает запасной index.html.
    assert response.status_code == 200
    assert response.text == "<html>entry</html>"


def test_extra_routers_are_mounted_after_core_routes(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    router = APIRouter()

    @router.get("/api/v1/ops/ping")
    def ping() -> dict[str, str]:
        return {"answer": "pong"}

    state = make_state()
    client = make_client(state, extra_routers=[router])
    # Чужой маршрут доступен и защищён тем же промежуточным обработчиком.
    assert client.get("/api/v1/ops/ping").status_code == 401
    _session(client)
    response = client.get("/api/v1/ops/ping")
    assert response.status_code == 200
    assert response.json() == {"answer": "pong"}


def test_openapi_schema_published_with_camel_case_fields(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    _session(client)

    response = client.get("/api/v1/openapi.json")
    assert response.status_code == 200
    schema = response.json()
    assert "/api/v1/auth/session" in schema["paths"]
    assert "/api/v1/system/status" in schema["paths"]
    assert "/api/v1/settings" in schema["paths"]
    components = schema["components"]["schemas"]
    # Имена полей в схеме — camelCase (FR-GEN-03).
    assert "ticketTtlSec" in components["TicketOut"]["properties"]
    assert "startedAt" in components["SystemStatus"]["properties"]
    assert "devOrigin" in components["SystemStatus"]["properties"]
    assert "serverPort" in components["Settings"]["properties"]


def test_openapi_requires_session(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    # Схема — API-путь: без сеанса отказ auth.required (таблица 10.4.2).
    assert client.get("/api/v1/openapi.json").status_code == 401


def test_unknown_method_gets_error_envelope(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    _session(client)
    # PATCH на GET-маршруте: конверт ошибки метода, а не заглушка Starlette.
    response = client.patch("/api/v1/system/status", headers={STATE_HEADER: STATE_HEADER_VALUE})
    assert response.status_code == 405
    assert response.json()["error"]["code"] == "request.method_not_allowed"
    # Заголовки ответа сервера сохраняются (дефект из ревью: дублирующий
    # обработчик их терял).
    assert response.headers["allow"] == "GET"
