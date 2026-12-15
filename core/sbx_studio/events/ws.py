"""Концентратор WebSocket-соединений: подписки, догонение по `seq`, медленный клиент (10.6.5).

Протокол. Сервер → клиент: конверт `EventEnvelope`, `{"type": "pong"}`,
`{"type": "reset", "data": {"from": <seq>}}`. Клиент → сервер:
`{"type": "subscribe"|"unsubscribe", "topics": [...]}`, `{"type": "ping"}`.
Исходящая очередь больше 1000 сообщений — соединение закрывается кодом 1013.
Проверки Origin и cookie при установке соединения делает корень композиции.
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect

from sbx_studio.events.bus import EventBus, Subscription
from sbx_studio.ops.models import EventEnvelope

SLOW_CLIENT_LIMIT = 1_000  # сообщений в исходящей очереди, после которых — 1013
CLOSE_SLOW_CLIENT = 1013

_OutgoingItem = EventEnvelope | dict[str, Any]


class EventsHub:
    """Принимает соединения `/events`, ведёт подписки и доставку сообщений."""

    def __init__(self, bus: EventBus) -> None:
        self._bus = bus

    async def handle(self, websocket: WebSocket) -> None:
        """Полный цикл одного соединения: приём, догонение, доставка, закрытие."""
        await websocket.accept()
        subscription = self._bus.subscribe()
        outgoing: asyncio.Queue[_OutgoingItem] = asyncio.Queue()
        pump = asyncio.get_running_loop().create_task(self._pump(subscription, outgoing))
        writer = asyncio.get_running_loop().create_task(
            self._write_loop(websocket, subscription, outgoing)
        )
        try:
            self._replay_once(websocket, outgoing)
            await self._read_loop(websocket, subscription, outgoing)
        except WebSocketDisconnect:
            pass
        finally:
            subscription.close()
            pump.cancel()
            writer.cancel()
            await asyncio.gather(pump, writer, return_exceptions=True)

    async def _pump(
        self,
        subscription: Subscription,
        outgoing: asyncio.Queue[_OutgoingItem],
    ) -> None:
        """Переливает события подписки в исходящую очередь сообщения за сообщением."""
        while True:
            envelope = await subscription.receive()
            if envelope is None:
                return
            outgoing.put_nowait(envelope)

    def _replay_once(self, websocket: WebSocket, outgoing: asyncio.Queue[_OutgoingItem]) -> None:
        """Догонение после переподключения: `reset`, если `since` старше буфера (10.6.5)."""
        raw_since = websocket.query_params.get("since")
        if raw_since is None:
            return
        try:
            since = int(raw_since)
        except ValueError:
            # Кривой `since` нельзя трактовать как «всё получено»: клиент сбрасывает
            # состояние и догоняет с самого старого события в буфере.
            first = self._bus.first_seq
            outgoing.put_nowait({"type": "reset", "data": {"from": first if first else 1}})
            return
        replay, complete = self._bus.events_since(since)
        if not complete:
            first = self._bus.first_seq
            # Сброс уходит первым, потом повтор из буфера: порядок в исходящей очереди.
            outgoing.put_nowait(
                {"type": "reset", "data": {"from": first if first is not None else since}}
            )
        for envelope in replay:
            outgoing.put_nowait(envelope)

    async def _read_loop(
        self,
        websocket: WebSocket,
        subscription: Subscription,
        outgoing: asyncio.Queue[_OutgoingItem],
    ) -> None:
        """Сообщения клиента: подписки на темы и ping."""
        while True:
            raw = await websocket.receive_text()
            message = self._parse(raw)
            if message is None:
                continue
            kind = message.get("type")
            if kind == "ping":
                outgoing.put_nowait({"type": "pong"})
            elif kind == "subscribe":
                subscription.topics = self._merge_topics(subscription.topics, message)
            elif kind == "unsubscribe":
                subscription.topics = self._drop_topics(subscription.topics, message)

    async def _write_loop(
        self,
        websocket: WebSocket,
        subscription: Subscription,
        outgoing: asyncio.Queue[_OutgoingItem],
    ) -> None:
        """Доставляет сообщения; переполнившейся очереди — закрытие кодом 1013 (10.6.5)."""
        while True:
            item = await outgoing.get()
            if subscription.overflow or outgoing.qsize() > SLOW_CLIENT_LIMIT:
                await websocket.close(code=CLOSE_SLOW_CLIENT)
                return
            await websocket.send_text(self._encode(item))

    def _parse(self, raw: str) -> dict[str, Any] | None:
        try:
            message = json.loads(raw)
        except json.JSONDecodeError:
            return None
        return message if isinstance(message, dict) else None

    def _message_topics(self, message: dict[str, Any]) -> list[str]:
        raw_topics = message.get("topics", [])
        if not isinstance(raw_topics, list):
            return []
        return [topic for topic in raw_topics if isinstance(topic, str)]

    def _merge_topics(self, current: set[str] | None, message: dict[str, Any]) -> set[str]:
        topics = set(current) if current is not None else set()
        topics.update(self._message_topics(message))
        return topics

    def _drop_topics(self, current: set[str] | None, message: dict[str, Any]) -> set[str]:
        topics = set(current) if current is not None else set()
        for topic in self._message_topics(message):
            topics.discard(topic)
        return topics

    def _encode(self, item: _OutgoingItem) -> str:
        if isinstance(item, EventEnvelope):
            return item.model_dump_json(by_alias=True)
        return json.dumps(item)
