"""Тесты маршрута `/events`: протокол WebSocket через TestClient (T-1.4.3)."""

from __future__ import annotations

import json
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.events import build_events_router
from sbx_studio.events.bus import EventBus
from sbx_studio.events.ws import EventsHub

PREFIX = "/api/v1"


def _wait_subscribers(client: TestClient, topic: str, expected: int) -> None:
    """Сообщения по WebSocket обрабатываются асинхронно — ждём счётчик с пределом."""
    deadline = time.monotonic() + 2.0
    while time.monotonic() < deadline:
        count = client.get(f"{PREFIX}/test/subscribers", params={"topic": topic}).json()
        if count == {"count": expected}:
            return
        time.sleep(0.02)
    raise AssertionError(f"subscriber count for {topic} never reached {expected}")


@pytest.fixture
def ws_app() -> FastAPI:
    """Приложение с маршрутом событий и тестовой точкой, публикующей события в шину.

    Публикация идёт внутри цикла событий приложения: шина не трогается из другого потока.
    """
    bus = EventBus(global_buffer_size=3)
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(build_events_router(EventsHub(bus)), prefix=PREFIX)

    @app.post(f"{PREFIX}/test/emit")
    async def emit() -> dict[str, int]:
        first = bus.publish("op.updated", {"operation": {"id": "op_x"}}, op="op_x")
        bus.publish("op.log", {"line": 1, "text": "row"}, op="op_x")
        third = bus.publish("notify", {"level": "info", "code": "saved", "params": {}})
        return {"first": first.seq, "last": third.seq}

    @app.get(f"{PREFIX}/test/subscribers")
    async def subscribers(topic: str) -> dict[str, int]:
        return {"count": bus.subscriber_count(topic)}

    ws_app.bus = bus  # type: ignore[attr-defined]
    return app


def test_ping_answered_with_pong(ws_app: FastAPI) -> None:
    client = TestClient(ws_app)
    with client.websocket_connect(f"{PREFIX}/events") as websocket:
        websocket.send_json({"type": "ping"})
        assert websocket.receive_json() == {"type": "pong"}


def test_events_delivered_as_envelopes(ws_app: FastAPI) -> None:
    client = TestClient(ws_app)
    with client.websocket_connect(f"{PREFIX}/events") as websocket:
        client.post(f"{PREFIX}/test/emit")
        first = websocket.receive_json()
        assert first["seq"] >= 1
        assert first["kind"] == "op.updated"
        assert first["op"] == "op_x"
        assert "ts" in first
        second = websocket.receive_json()
        assert second["kind"] == "op.log"
        assert second["data"]["text"] == "row"


def test_subscribe_topics_filter_events(ws_app: FastAPI) -> None:
    client = TestClient(ws_app)
    with client.websocket_connect(f"{PREFIX}/events") as websocket:
        websocket.send_json({"type": "subscribe", "topics": ["op.log"]})
        _wait_subscribers(client, "op.log", 1)
        client.post(f"{PREFIX}/test/emit")

        delivered = websocket.receive_json()
        assert delivered["kind"] == "op.log"  # пришло только событие выбранной темы
        assert delivered["data"]["text"] == "row"


def test_replay_and_reset_on_reconnect(ws_app: FastAPI) -> None:
    """Переподключение с `since`: из буфера — повтор, старше буфера — reset (10.6.5)."""
    client = TestClient(ws_app)
    client.post(f"{PREFIX}/test/emit")  # seq 1..3 при буфере на 3 сообщения

    with client.websocket_connect(f"{PREFIX}/events?since=1") as websocket:
        delivered = [websocket.receive_json() for _ in range(2)]
        assert [message["seq"] for message in delivered] == [2, 3]
        assert all("type" not in message for message in delivered)

    client.post(f"{PREFIX}/test/emit")  # seq 4..6; буфер вытеснил 1..3

    with client.websocket_connect(f"{PREFIX}/events?since=1") as websocket:
        reset = websocket.receive_json()
        assert reset == {"type": "reset", "data": {"from": 4}}
        replayed = [websocket.receive_json() for _ in range(3)]
        assert [message["seq"] for message in replayed] == [4, 5, 6]


def test_unsubscribe_stops_delivery(ws_app: FastAPI) -> None:
    client = TestClient(ws_app)
    with client.websocket_connect(f"{PREFIX}/events") as websocket:
        websocket.send_json({"type": "subscribe", "topics": ["notify"]})
        _wait_subscribers(client, "notify", 1)
        websocket.send_json({"type": "unsubscribe", "topics": ["notify"]})
        # После отписки подписчик темы не считается: доставка новому событию не пойдёт.
        _wait_subscribers(client, "notify", 0)


def test_envelope_json_uses_camel_keys(ws_app: FastAPI) -> None:
    """Конверт уходит в договорном виде: seq, ts, kind, op, data."""
    client = TestClient(ws_app)
    with client.websocket_connect(f"{PREFIX}/events") as websocket:
        client.post(f"{PREFIX}/test/emit")
        raw = websocket.receive_text()
        payload = json.loads(raw)
        assert set(payload) == {"seq", "ts", "kind", "op", "data"}
