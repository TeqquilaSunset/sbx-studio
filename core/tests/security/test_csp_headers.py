"""Политика безопасности содержимого и прочие заголовки ответов (10.4.3, NFR-SEC-05).

Пункт 10.4.4: заголовок политики присутствует на каждом ответе — и на API, и на
статике. Проверка собранного интерфейса на инлайн-скрипты и WebSocket добавляется
на интеграции (интерфейс ещё не собран).
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from sbx_studio.app.state import AppState

BOOTSTRAP = "b" * 43
PORT = 8123


def _expected_csp(port: int) -> str:
    return (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data:; font-src 'self'; "
        f"connect-src 'self' ws://127.0.0.1:{port} ws://localhost:{port}; "
        "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    )


def _security_headers(response: Any) -> dict[str, str]:
    return {
        "content-security-policy": response.headers.get("content-security-policy", ""),
        "x-content-type-options": response.headers.get("x-content-type-options", ""),
        "referrer-policy": response.headers.get("referrer-policy", ""),
    }


def test_csp_on_api_response(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    response = client.get("/api/v1/system/status")
    headers = _security_headers(response)
    assert headers["content-security-policy"] == _expected_csp(PORT)
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["referrer-policy"] == "no-referrer"


def test_csp_on_error_response(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    # Ответ отказа промежуточного обработчика несёт те же заголовки.
    response = client.get("/api/v1/system/status", headers={"Host": "evil.example:1"})
    headers = _security_headers(response)
    assert headers["content-security-policy"] == _expected_csp(PORT)
    assert headers["x-content-type-options"] == "nosniff"


def test_csp_on_static_response_with_built_ui(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient], tmp_path: Path
) -> None:
    # Собранный интерфейс лежит в каталоге webui; статика тоже с политикой.
    webui = tmp_path / "webui"
    webui.mkdir()
    (webui / "index.html").write_text(
        "<!doctype html><html><body>app</body></html>", encoding="utf-8"
    )
    (webui / "app.js").write_text("console.log('app');", encoding="utf-8")
    state = make_state(webui_dir=webui)
    client = make_client(state)

    for path in ("/", "/index.html", "/app.js", "/some/spa/route"):
        response = client.get(path)
        assert response.status_code == 200, path
        assert _security_headers(response)["content-security-policy"] == _expected_csp(PORT)


def test_csp_when_ui_missing(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    response = client.get("/")
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "system.ui_missing"
    assert _security_headers(response)["content-security-policy"] == _expected_csp(PORT)
