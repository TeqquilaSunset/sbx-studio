"""Проверки рукопожатия WebSocket `/api/v1/events` (10.4.2, 10.4.4, NFR-SEC-04).

Отказ до принятия соединения — HTTP-ответ с тем же телом ошибки, что и для
обычных запросов: чужой Host — 421, чужой Origin — 403, нет cookie — 401.
Негативные проверки идут на уровне ASGI: TestClient не транслирует HTTP-отказ
на websocket-скоупе, а настоящий порядок проверяет промежуточный обработчик.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from functools import partial
from typing import Any, cast

from fastapi import APIRouter
from fastapi.testclient import TestClient
from starlette.types import Message, Receive, Scope, Send

from sbx_studio.api.events import build_events_router
from sbx_studio.api.security import (
    SESSION_COOKIE,
    SecurityMiddleware,
    SecurityPolicy,
    SessionAuthenticator,
)
from sbx_studio.app.state import AppState
from sbx_studio.events.bus import EventBus
from sbx_studio.events.ws import EventsHub
from sbx_studio.ops.models import EventEnvelope
from sbx_studio.shared.text import Params

PORT = 8123
EVENTS_PATH = "/api/v1/events"

# ASGI-скоуп рукопожатия: тип websocket, как его даёт сервер.
HOST_HEADERS = [("host", f"127.0.0.1:{PORT}")]


def _scope(path: str = EVENTS_PATH, extra_headers: list[tuple[str, str]] | None = None) -> Scope:
    headers = [(name.encode("latin-1"), value.encode("latin-1")) for name, value in HOST_HEADERS]
    for name, value in extra_headers or []:
        headers.append((name.encode("latin-1"), value.encode("latin-1")))
    return {
        "type": "websocket",
        "path": path,
        "headers": headers,
        "query_string": b"",
        "client": ("127.0.0.1", 50505),
        "server": ("127.0.0.1", PORT),
    }


class _StubApp:
    """Приложение за промежуточным обработчиком: отмечает, что его вызвали."""

    def __init__(self) -> None:
        self.called: Any = None

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        self.called = scope


class _CaptureSend:
    """Собирает HTTP-ответ, которым промежуточный обработчик отклонил рукопожатие.

    Starlette отвечает на websocket-скоупе сообщениями `websocket.http.response.*`,
    uvicorn переводит их в настоящий HTTP-отказ при рукопожатии.
    """

    def __init__(self) -> None:
        self.start: Any = None
        self.body = b""

    async def __call__(self, message: Message) -> None:
        kind = message["type"]
        if kind in ("http.response.start", "websocket.http.response.start"):
            self.start = message
        elif kind in ("http.response.body", "websocket.http.response.body"):
            self.body += message.get("body", b"")


async def _never_receive() -> Message:
    raise AssertionError("rejected handshake must not read from the socket")


def _deny(
    app: _StubApp,
    policy: SecurityPolicy,
    auth: SessionAuthenticator,
    scope: Scope,
) -> tuple[_CaptureSend, _StubApp]:
    """Прогоняет рукопожатие через промежуточный обработчик, собирает ответ."""
    middleware = SecurityMiddleware(app, policy=policy, auth=auth)
    capture = _CaptureSend()
    asyncio.run(middleware(scope, _never_receive, capture))
    return capture, app


def _session_token(state: AppState) -> str:
    session = state.auth.consume_ticket(state.auth.issue_ticket())
    assert session is not None
    return session.token


def test_websocket_foreign_origin_is_denied_before_accept(
    make_state: Callable[..., AppState],
) -> None:
    state = make_state()
    app = _StubApp()
    token = _session_token(state)
    scope = _scope(
        extra_headers=[
            ("Origin", "http://evil.example:80"),
            ("Cookie", f"{SESSION_COOKIE}={token}"),
        ]
    )

    capture, app = _deny(app, state.policy, state.auth, scope)

    assert capture.start is not None and capture.start["status"] == 403
    assert json.loads(capture.body)["error"]["code"] == "auth.origin_not_allowed"
    assert app.called is None  # соединение не принято, концентратор не запускался


def test_websocket_without_cookie_is_denied(make_state: Callable[..., AppState]) -> None:
    state = make_state()
    app = _StubApp()
    scope = _scope()

    capture, app = _deny(app, state.policy, state.auth, scope)

    assert capture.start is not None and capture.start["status"] == 401
    assert json.loads(capture.body)["error"]["code"] == "auth.required"
    assert app.called is None


def test_terminal_websocket_is_checked_like_events(
    make_state: Callable[..., AppState],
) -> None:
    """Рукопожатие терминала `/pty/sessions/{id}` проходит те же проверки (10.60)."""
    state = make_state()
    token = _session_token(state)
    path = "/api/v1/pty/sessions/pty-0123456789ab"

    # Без cookie — отказ до принятия соединения, вывод сеанса недоступен
    app = _StubApp()
    capture, app = _deny(app, state.policy, state.auth, _scope(path))
    assert capture.start is not None and capture.start["status"] == 401
    assert json.loads(capture.body)["error"]["code"] == "auth.required"
    assert app.called is None

    # Чужой Origin даже с правильным cookie — отказ
    app = _StubApp()
    capture, app = _deny(
        app,
        state.policy,
        state.auth,
        _scope(
            path,
            extra_headers=[
                ("Origin", "http://evil.example:80"),
                ("Cookie", f"{SESSION_COOKIE}={token}"),
            ],
        ),
    )
    assert capture.start is not None and capture.start["status"] == 403
    assert json.loads(capture.body)["error"]["code"] == "auth.origin_not_allowed"
    assert app.called is None


def test_websocket_foreign_host_is_denied(make_state: Callable[..., AppState]) -> None:
    state = make_state()
    app = _StubApp()
    token = _session_token(state)
    scope = _scope(
        extra_headers=[
            ("Host", "attacker.example:9999"),
            ("Origin", "http://evil.example:80"),
            ("Cookie", f"{SESSION_COOKIE}={token}"),
        ]
    )

    capture, app = _deny(app, state.policy, state.auth, scope)

    # Порядок таблицы 10.4.2: Host проверяется первым, Origin и cookie после него.
    assert capture.start is not None and capture.start["status"] == 421
    assert json.loads(capture.body)["error"]["code"] == "auth.host_not_allowed"
    assert app.called is None


def test_websocket_origin_checked_before_cookie(make_state: Callable[..., AppState]) -> None:
    """Чужой Origin без cookie: отказ по Origin (403), а не по cookie (401)."""
    state = make_state()
    app = _StubApp()
    scope = _scope(extra_headers=[("Origin", "http://evil.example:80")])

    capture, _ = _deny(app, state.policy, state.auth, scope)

    assert capture.start is not None and capture.start["status"] == 403
    assert json.loads(capture.body)["error"]["code"] == "auth.origin_not_allowed"


def test_websocket_with_cookie_reaches_the_hub(make_state: Callable[..., AppState]) -> None:
    """Рукопожатие с cookie проходит проверки: концентратор получает соединение."""
    state = make_state()
    app = _StubApp()
    token = _session_token(state)
    scope = _scope(extra_headers=[("Cookie", f"{SESSION_COOKIE}={token}")])

    capture, app = _deny(app, state.policy, state.auth, scope)

    assert capture.start is None  # отказа нет
    assert app.called is scope


def test_non_api_websocket_passes_without_checks(make_state: Callable[..., AppState]) -> None:
    """Вне `/api` проверок рукопожатия нет (таких маршрутов в ядре нет)."""
    state = make_state()
    app = _StubApp()
    middleware = SecurityMiddleware(app, policy=state.policy, auth=state.auth)
    scope = _scope(path="/other")
    capture = _CaptureSend()

    async def call() -> None:
        await middleware(scope, _never_receive, capture)

    asyncio.run(call())

    assert capture.start is None
    assert app.called is scope


def test_websocket_stream_delivers_events_with_cookie(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    """Полный путь: cookie → проверки → концентратор → событие подписчику."""
    state = make_state()
    bus = EventBus()
    versioned = APIRouter()
    versioned.include_router(build_events_router(EventsHub(bus)), prefix="/api/v1")
    client = make_client(state, extra_routers=[versioned])

    token = _session_token(state)
    # Host задаётся явно: TestClient для websocket-рукопожатия шлёт "testserver".
    with client.websocket_connect(
        EVENTS_PATH,
        headers={"Cookie": f"{SESSION_COOKIE}={token}", "Host": f"127.0.0.1:{PORT}"},
    ) as websocket:
        websocket.send_json({"type": "ping"})
        # Публикация на цикле TestClient: шина живёт в его потоке.
        envelope: EventEnvelope = websocket.portal.call(
            partial(bus.publish, "sandbox.updated", cast(Params, {"n": 1}))
        )
        got_pong = False
        got_event = False
        for _ in range(2):
            message = json.loads(websocket.receive_text())
            if message.get("type") == "pong":
                got_pong = True
            elif message.get("kind") == "sandbox.updated":
                assert message["seq"] == envelope.seq
                assert message["data"] == {"n": 1}
                got_event = True
        assert got_pong and got_event
