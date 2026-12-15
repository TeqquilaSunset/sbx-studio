"""Контракт маршрутов входа в Docker (FR-ONB-04, раздел 4.8): модели, заголовок, коды.

Приложение собирается как настоящее: каркас API с проверкой сеанса и заголовка
`X-Sbx-Studio`, служба входа на поддельном источнике псевдотерминала.
"""

from __future__ import annotations

import re
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.login import build_login_router
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.diagnostics.login import LoginService
from sbx_studio.sbx.models import DiagnoseCheck, DiagnoseReport
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
UTC_MS = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")


class ManualPty:
    """Поддельный псевдотерминал: вывод и выход по команде теста."""

    def __init__(
        self,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> None:
        self._on_output = on_output
        self._on_exit = on_exit
        self.written: list[str] = []
        self.ctrl_c_calls = 0
        self.resizes: list[tuple[int, int]] = []
        self.close_calls = 0
        self._closed = False
        self._exit_code: int | None = None

    def emit(self, text: str) -> None:
        self._on_output(text)

    def finish(self, exit_code: int) -> None:
        self._exit_code = exit_code
        self._on_exit(exit_code)

    def write(self, text: str) -> None:
        self.written.append(text)

    def ctrl_c(self) -> None:
        self.ctrl_c_calls += 1
        if not self._closed and self._exit_code is None:
            self._exit_code = 130
            self._on_exit(130)

    def resize(self, rows: int, cols: int) -> None:
        self.resizes.append((rows, cols))

    def close(self) -> None:
        self.close_calls += 1
        self._closed = True

    def is_alive(self) -> bool:
        return not self._closed and self._exit_code is None

    def exit_code(self) -> int | None:
        return self._exit_code


class ManualSource:
    """Источник поддельных сессий; хранит последнюю открытую."""

    def __init__(self) -> None:
        self.pty: ManualPty | None = None

    def open(
        self,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> ManualPty:
        self.pty = ManualPty(on_output, on_exit)
        return self.pty


class Harness:
    """Каркас API + служба входа на поддельном источнике."""

    def __init__(self, tmp_path: Path) -> None:
        self.source = ManualSource()
        self.authenticated = True
        self.diagnose_calls = 0

        def diagnose() -> DiagnoseReport:
            self.diagnose_calls += 1
            status = "pass" if self.authenticated else "fail"
            return DiagnoseReport(
                checks=[DiagnoseCheck(id="authentication", name="Authentication", status=status)]
            )

        self.service = LoginService(source=self.source, diagnose=diagnose)
        scrubber = SecretScrubber()
        state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=tmp_path, port=PORT),
            settings=SettingsStore(tmp_path / "settings.json"),
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=tmp_path / "webui",
        )
        versioned = APIRouter()
        versioned.include_router(build_login_router(self.service), prefix=PREFIX)
        self.app = create_app(state, extra_routers=[versioned])
        self.client = TestClient(self.app, base_url=f"http://127.0.0.1:{PORT}")
        ticket = self.client.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()[
            "ticket"
        ]
        exchanged = self.client.post(
            f"{PREFIX}/auth/session",
            json={"ticket": ticket},
            headers=STATE_HEADER_ONLY,
        )
        assert exchanged.status_code == 204

    @property
    def pty(self) -> ManualPty:
        assert self.source.pty is not None
        return self.source.pty


def wait_status(service: LoginService, status: str, timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        current = service.current()
        if current is not None and current.status == status:
            return
        time.sleep(0.02)
    raise AssertionError(f"login status never became {status}")


def test_login_start_returns_contract_session(tmp_path: Path) -> None:
    """POST /system/login — 202 и LoginSessionInfo с camelCase-полями и UTC с мс."""
    h = Harness(tmp_path)
    response = h.client.post(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY)

    assert response.status_code == 202
    body = response.json()
    assert set(body) == {
        "id",
        "status",
        "authUrl",
        "startedAt",
        "expiresAt",
        "finishedAt",
        "error",
        "tail",
    }
    assert body["status"] == "pending"
    assert body["authUrl"] is None
    assert body["finishedAt"] is None
    assert body["error"] is None
    assert body["tail"] == []
    assert UTC_MS.match(body["startedAt"])
    assert UTC_MS.match(body["expiresAt"])

    current = h.client.get(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY)
    assert current.status_code == 200
    assert current.json()["id"] == body["id"]
    by_id = h.client.get(f"{PREFIX}/system/login/{body['id']}", headers=STATE_HEADER_ONLY)
    assert by_id.status_code == 200
    assert by_id.json()["id"] == body["id"]


def test_login_get_returns_null_before_start(tmp_path: Path) -> None:
    h = Harness(tmp_path)
    response = h.client.get(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY)
    assert response.status_code == 200
    assert response.json() is None


def test_login_post_requires_state_header_and_session(tmp_path: Path) -> None:
    """POST без X-Sbx-Studio — 403; запрос без cookie сеанса — 401."""
    h = Harness(tmp_path)
    no_header = h.client.post(f"{PREFIX}/system/login")
    assert no_header.status_code == 403
    assert no_header.json()["error"]["code"] == "auth.state_header_required"

    anonymous = TestClient(h.app, base_url=f"http://127.0.0.1:{PORT}")
    assert anonymous.get(f"{PREFIX}/system/login").status_code == 401
    assert anonymous.post(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY).status_code == 401


def test_login_repeat_start_conflicts_with_code(tmp_path: Path) -> None:
    """Активная сессия: повторный старт — 409 login.already_running."""
    h = Harness(tmp_path)
    first = h.client.post(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY)
    assert first.status_code == 202

    second = h.client.post(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY)
    assert second.status_code == 409
    error = second.json()["error"]
    assert error["code"] == "login.already_running"
    assert error["params"]["id"] == first.json()["id"]


def test_login_unknown_session_is_not_found(tmp_path: Path) -> None:
    h = Harness(tmp_path)
    for method, path, body in (
        ("get", "/system/login/login-absent", None),
        ("post", "/system/login/login-absent/input", {"text": "x"}),
        ("post", "/system/login/login-absent/resize", {"cols": 80, "rows": 24}),
        ("post", "/system/login/login-absent/cancel", None),
    ):
        response = getattr(h.client, method)(
            f"{PREFIX}{path}", headers=STATE_HEADER_ONLY, **({"json": body} if body else {})
        )
        assert response.status_code == 404, (method, path)
        assert response.json()["error"]["code"] == "login.not_found"


def test_login_input_resize_and_cancel(tmp_path: Path) -> None:
    """Ввод (включая Ctrl+C), размер и отмена: 202, 202, 202 LoginSessionInfo cancelled."""
    h = Harness(tmp_path)
    session = h.client.post(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY).json()
    session_id = session["id"]

    typed = h.client.post(
        f"{PREFIX}/system/login/{session_id}/input",
        json={"text": "who"},
        headers=STATE_HEADER_ONLY,
    )
    assert typed.status_code == 202
    assert typed.json() == {}
    assert h.pty.written == ["who\r"]

    interrupt = h.client.post(
        f"{PREFIX}/system/login/{session_id}/input",
        json={"text": "\u0003"},
        headers=STATE_HEADER_ONLY,
    )
    assert interrupt.status_code == 202
    assert h.pty.ctrl_c_calls == 1
    # Ctrl+C в тесте завершает подделку: сессия получает исход по diagnose
    wait_status(h.service, "authenticated")

    second = h.client.post(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY)
    assert second.status_code == 202
    second_id = second.json()["id"]
    resized = h.client.post(
        f"{PREFIX}/system/login/{second_id}/resize",
        json={"cols": 120, "rows": 40},
        headers=STATE_HEADER_ONLY,
    )
    assert resized.status_code == 202
    assert h.pty.resizes == [(40, 120)]

    cancelled = h.client.post(
        f"{PREFIX}/system/login/{second_id}/cancel", headers=STATE_HEADER_ONLY
    )
    assert cancelled.status_code == 202
    body = cancelled.json()
    assert body["id"] == second_id
    assert body["status"] == "cancelled"
    assert body["finishedAt"] is not None
    assert body["error"] is None
    assert h.pty.close_calls >= 1

    inactive = h.client.post(
        f"{PREFIX}/system/login/{second_id}/input",
        json={"text": "x"},
        headers=STATE_HEADER_ONLY,
    )
    assert inactive.status_code == 409
    assert inactive.json()["error"]["code"] == "login.not_active"


def test_login_invalid_bodies_rejected_with_request_invalid(tmp_path: Path) -> None:
    h = Harness(tmp_path)
    session_id = h.client.post(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY).json()["id"]

    empty = h.client.post(
        f"{PREFIX}/system/login/{session_id}/input",
        json={"text": ""},
        headers=STATE_HEADER_ONLY,
    )
    assert empty.status_code == 400
    assert empty.json()["error"]["code"] == "request.invalid"

    bad_size = h.client.post(
        f"{PREFIX}/system/login/{session_id}/resize",
        json={"cols": 1, "rows": 24},
        headers=STATE_HEADER_ONLY,
    )
    assert bad_size.status_code == 400
    assert bad_size.json()["error"]["code"] == "request.invalid"


def test_login_output_url_tail_and_successful_outcome(tmp_path: Path) -> None:
    """Вывод попадает в tail и authUrl; завершение с diagnose pass — authenticated."""
    h = Harness(tmp_path)
    session_id = h.client.post(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY).json()["id"]
    h.pty.emit("  Your browser will now be opened to:\r\n")
    h.pty.emit("  https://login.docker.com/activate?user_code=XXXX-XXXX\r\n")
    h.pty.emit("  Waiting for authentication...\r\n")
    h.pty.finish(0)
    wait_status(h.service, "authenticated")

    body = h.client.get(f"{PREFIX}/system/login/{session_id}", headers=STATE_HEADER_ONLY).json()
    assert body["status"] == "authenticated"
    assert body["authUrl"] == "https://login.docker.com/activate?user_code=XXXX-XXXX"
    assert body["finishedAt"] is not None
    assert body["error"] is None
    assert "Waiting for authentication..." in "".join(body["tail"])
    assert h.diagnose_calls == 1

    # Повтор после завершённой сессии разрешён (FR-ONB-04).
    retry = h.client.post(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY)
    assert retry.status_code == 202
    assert retry.json()["id"] != session_id
    assert retry.json()["status"] == "pending"


def test_login_failed_outcome_carries_error_body(tmp_path: Path) -> None:
    """diagnose без проверки authentication — статус failed и код login.failed."""
    h = Harness(tmp_path)
    h.authenticated = False
    h.client.post(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY)
    h.pty.emit("  Waiting for authentication...\r\n")
    h.pty.finish(0)
    wait_status(h.service, "failed")

    body = h.client.get(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY).json()
    assert body["status"] == "failed"
    assert body["error"]["code"] == "login.failed"
    assert body["error"]["params"]["exitCode"] == 0
    assert body["finishedAt"] is not None
    assert h.diagnose_calls == 1


def test_login_expired_after_timeout(tmp_path: Path) -> None:
    """Ожидание не дольше таймаута: сессия истекает с кодом login.expired."""
    source = ManualSource()
    service = LoginService(
        source=source,
        diagnose=lambda: DiagnoseReport(
            checks=[DiagnoseCheck(id="authentication", name="Authentication", status="pass")]
        ),
        timeout_sec=0.05,
    )
    scrubber = SecretScrubber()
    state = AppState(
        version="0.1.0.dev0",
        config=AppConfig.create(data_dir=tmp_path, port=PORT),
        settings=SettingsStore(tmp_path / "settings.json"),
        auth=AuthService(BOOTSTRAP, scrubber=scrubber),
        scrubber=scrubber,
        policy=SecurityPolicy(port=PORT),
        port=PORT,
        started_at=utcnow(),
        webui_dir=tmp_path / "webui",
    )
    versioned = APIRouter()
    versioned.include_router(build_login_router(service), prefix=PREFIX)
    client = TestClient(
        create_app(state, extra_routers=[versioned]), base_url=f"http://127.0.0.1:{PORT}"
    )
    ticket = client.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()["ticket"]
    client.post(f"{PREFIX}/auth/session", json={"ticket": ticket}, headers=STATE_HEADER_ONLY)
    started = client.post(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY)
    assert started.status_code == 202

    wait_status(service, "expired")
    body = client.get(f"{PREFIX}/system/login", headers=STATE_HEADER_ONLY).json()
    assert body["status"] == "expired"
    assert body["error"]["code"] == "login.expired"
    assert body["finishedAt"] is not None
    assert source.pty is not None and source.pty.close_calls >= 1


def test_no_arbitrary_command_routes(tmp_path: Path) -> None:
    """Конечных точек произвольного выполнения команд нет: только вход."""
    h = Harness(tmp_path)
    paths: dict[str, Any] = h.client.get(f"{PREFIX}/openapi.json").json()["paths"]
    login_paths = sorted(path for path in paths if "/system/login" in path)
    assert login_paths == [
        "/api/v1/system/login",
        "/api/v1/system/login/{session_id}",
        "/api/v1/system/login/{session_id}/cancel",
        "/api/v1/system/login/{session_id}/input",
        "/api/v1/system/login/{session_id}/resize",
    ]
