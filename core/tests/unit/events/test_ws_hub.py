"""Тесты концентратора WebSocket: подписки, догонение, reset, медленный клиент (10.6.5)."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Callable
from typing import Any, cast

from fastapi import WebSocket, WebSocketDisconnect

from sbx_studio.events.bus import EventBus
from sbx_studio.events.ws import CLOSE_SLOW_CLIENT, SLOW_CLIENT_LIMIT, EventsHub
from sbx_studio.ops.models import EventEnvelope
from sbx_studio.shared.models import utcnow

DISCONNECT = object()  # маркер «клиент закрыл соединение»
DISCONNECT_DELAY = 0.03  # пауза перед разрывом: писатель успевает отправить остаток


class FakeWebSocket:
    """Подставное соединение: очередь входящих сообщений клиента и журнал ответов."""

    def __init__(self, query: dict[str, str] | None = None, send_delay: float = 0.0) -> None:
        self._queue: asyncio.Queue[Any] = asyncio.Queue()
        self._query = dict(query or {})
        self._send_delay = send_delay
        self.query_params = self._query
        self.accepted = False
        self.sent: list[str] = []
        self.closed_code: int | None = None

    # ——— интерфейс WebSocket для концентратора ————————————————————————

    async def accept(self) -> None:
        self.accepted = True

    async def send_text(self, text: str) -> None:
        if self._send_delay:
            await asyncio.sleep(self._send_delay)
        self.sent.append(text)

    async def receive_text(self) -> str:
        item = await self._queue.get()
        if item is DISCONNECT:
            await asyncio.sleep(DISCONNECT_DELAY)
            raise WebSocketDisconnect(code=1000)
        return str(item)

    async def close(self, code: int = 1000) -> None:
        self.closed_code = code

    # ——— управление из теста ——————————————————————————————————————————

    def client_sends(self, text: str) -> None:
        self._queue.put_nowait(text)

    def client_disconnects(self) -> None:
        self._queue.put_nowait(DISCONNECT)


async def run_until(condition: Callable[[], bool], timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        if time.monotonic() > deadline:
            raise AssertionError("condition not reached in time")
        await asyncio.sleep(0.01)


async def close_handle(task: asyncio.Task[None]) -> None:
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


def messages_of(websocket: FakeWebSocket) -> list[dict[str, Any]]:
    return [json.loads(text) for text in websocket.sent]


def _envelope(seq: int) -> EventEnvelope:
    from sbx_studio.ops.models import EventEnvelope

    return EventEnvelope(seq=seq, ts=utcnow(), kind="op.log", op=None, data={"line": seq})


async def test_ping_gets_pong() -> None:
    bus = EventBus()
    hub = EventsHub(bus)
    websocket = FakeWebSocket()
    task = asyncio.get_running_loop().create_task(hub.handle(cast("WebSocket", websocket)))

    websocket.client_sends(json.dumps({"type": "ping"}))
    await run_until(lambda: len(websocket.sent) == 1)

    websocket.client_disconnects()
    await task

    assert websocket.accepted
    assert messages_of(websocket) == [{"type": "pong"}]
    assert bus.subscriber_count("op.log") == 0  # подписка закрыта вместе с соединением


async def test_subscribe_and_unsubscribe_change_topics() -> None:
    bus = EventBus()
    hub = EventsHub(bus)
    websocket = FakeWebSocket()
    task = asyncio.get_running_loop().create_task(hub.handle(cast("WebSocket", websocket)))

    websocket.client_sends(json.dumps({"type": "subscribe", "topics": ["op.log"]}))
    await run_until(lambda: bus.subscriber_count("op.log") == 1)
    assert bus.subscriber_count("op.updated") == 0

    websocket.client_sends(json.dumps({"type": "subscribe", "topics": ["notify"]}))
    await run_until(lambda: bus.subscriber_count("notify") == 1)
    assert bus.subscriber_count("op.log") == 1  # темы складываются

    websocket.client_sends(json.dumps({"type": "unsubscribe", "topics": ["op.log"]}))
    await run_until(lambda: bus.subscriber_count("op.log") == 0)
    assert bus.subscriber_count("notify") == 1

    await close_handle(task)
    assert bus.subscriber_count("notify") == 0


async def test_events_reach_subscriber_after_subscribe() -> None:
    bus = EventBus()
    hub = EventsHub(bus)
    websocket = FakeWebSocket()
    task = asyncio.get_running_loop().create_task(hub.handle(cast("WebSocket", websocket)))

    websocket.client_sends(json.dumps({"type": "subscribe", "topics": ["op.log"]}))
    await run_until(lambda: bus.subscriber_count("op.log") == 1)

    bus.publish("op.updated", {"operation": {}})
    bus.publish("op.log", {"line": 7}, op="op_1")
    await run_until(lambda: len(websocket.sent) >= 1)

    delivered = messages_of(websocket)
    assert [message["kind"] for message in delivered] == ["op.log"]
    assert delivered[0]["data"] == {"line": 7}

    await close_handle(task)


async def test_replay_since_delivers_missed_events_without_reset() -> None:
    bus = EventBus()
    for number in range(1, 4):
        bus.publish("op.log", {"line": number})
    hub = EventsHub(bus)
    websocket = FakeWebSocket(query={"since": "1"})
    task = asyncio.get_running_loop().create_task(hub.handle(cast("WebSocket", websocket)))

    await run_until(lambda: len(websocket.sent) >= 2)

    delivered = messages_of(websocket)
    assert delivered[0].get("type") != "reset"  # буфер покрывает since — без reset
    assert [message["seq"] for message in delivered] == [2, 3]

    await close_handle(task)


async def test_reset_sent_when_since_older_than_buffer() -> None:
    bus = EventBus(global_buffer_size=3)
    for number in range(1, 6):
        bus.publish("op.log", {"line": number})
    hub = EventsHub(bus)
    websocket = FakeWebSocket(query={"since": "1"})
    task = asyncio.get_running_loop().create_task(hub.handle(cast("WebSocket", websocket)))

    await run_until(lambda: len(websocket.sent) >= 4)

    delivered = messages_of(websocket)
    assert delivered[0] == {"type": "reset", "data": {"from": 3}}
    assert [message["seq"] for message in delivered[1:]] == [3, 4, 5]

    await close_handle(task)


async def test_non_integer_since_sends_reset() -> None:
    """Кривой `since` не трактуется как «всё получено»: клиенту уходит reset (10.6.5)."""
    bus = EventBus()
    for number in range(1, 4):
        bus.publish("op.log", {"line": number})
    hub = EventsHub(bus)
    websocket = FakeWebSocket(query={"since": "abc"})
    task = asyncio.get_running_loop().create_task(hub.handle(cast("WebSocket", websocket)))

    await run_until(lambda: len(websocket.sent) >= 1)

    delivered = messages_of(websocket)
    assert delivered[0] == {"type": "reset", "data": {"from": 1}}
    # После сброса повтор из буфера не идёт: клиент начнёт догонять сам.
    assert len(delivered) == 1

    await close_handle(task)


async def test_slow_client_closed_with_1013() -> None:
    bus = EventBus()
    hub = EventsHub(bus)
    websocket = FakeWebSocket(send_delay=0.005)  # отправка медленнее потока
    task = asyncio.get_running_loop().create_task(hub.handle(cast("WebSocket", websocket)))
    await run_until(lambda: bus.subscriber_count("op.log") == 1)

    for number in range(SLOW_CLIENT_LIMIT + 100):
        bus.publish("op.log", {"line": number})

    await run_until(lambda: websocket.closed_code == CLOSE_SLOW_CLIENT, timeout=10)
    await close_handle(task)
    assert websocket.closed_code == CLOSE_SLOW_CLIENT


async def test_invalid_messages_are_ignored() -> None:
    bus = EventBus()
    hub = EventsHub(bus)
    websocket = FakeWebSocket()
    task = asyncio.get_running_loop().create_task(hub.handle(cast("WebSocket", websocket)))

    websocket.client_sends("not json")
    websocket.client_sends("42")
    await asyncio.sleep(0.05)

    assert websocket.sent == []  # соединение живо, мусор проигнорирован
    websocket.client_disconnects()
    await task
    assert bus.subscriber_count("op.log") == 0
