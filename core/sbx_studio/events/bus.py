"""Шина событий в памяти: конверты, кольцевые буферы, подписки (10.6.5).

Буферы: на операцию — 2000 последних событий (суммарно не больше 50 000),
общий — 1000. По `events_since` клиент догоняет поток после переподключения;
если запрошенный `seq` старше буфера, `complete` ложь — клиенту уходит `reset`.
"""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import Callable
from datetime import datetime

from sbx_studio.ops.models import EventEnvelope
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.text import Params

OP_BUFFER_SIZE = 2_000  # последних событий на операцию
OP_BUFFER_TOTAL = 50_000  # суммарный предел по всем операциям
GLOBAL_BUFFER_SIZE = 1_000
SUBSCRIPTION_QUEUE_SIZE = 1_000  # после этого подписчик считается медленным
TOPIC_ALL = "*"  # подписка на все события


class Subscription:
    """Очередь событий одного подписчика; темы фильтруются, переполнение — медленный клиент."""

    def __init__(self, *, queue_size: int = SUBSCRIPTION_QUEUE_SIZE) -> None:
        self.queue: asyncio.Queue[EventEnvelope] = asyncio.Queue(maxsize=queue_size)
        self.last_seq: int = 0
        self.topics: set[str] | None = None  # None — события всех видов
        self.closed: bool = False
        self.overflow: bool = False

    def interested(self, kind: str) -> bool:
        """Доставлять ли событие данного вида; пустой набор тем — ничего."""
        return self.topics is None or kind in self.topics or TOPIC_ALL in self.topics

    def enqueue(self, envelope: EventEnvelope) -> None:
        if self.closed:
            return
        try:
            self.queue.put_nowait(envelope)
            self.last_seq = envelope.seq
        except asyncio.QueueFull:
            # Медленный клиент: концентратор закроет соединение кодом 1013 (10.6.5).
            self.overflow = True

    async def receive(self) -> EventEnvelope | None:
        """Следующее событие; `None`, когда подписка закрыта и очередь пуста."""
        if self.closed and self.queue.empty():
            return None
        return await self.queue.get()

    def close(self) -> None:
        self.closed = True


class EventBus:
    """Публикация событий и раздача подписчикам с кольцевыми буферами для догонения."""

    def __init__(
        self,
        *,
        op_buffer_size: int = OP_BUFFER_SIZE,
        op_buffer_total: int = OP_BUFFER_TOTAL,
        global_buffer_size: int = GLOBAL_BUFFER_SIZE,
        clock: Callable[[], datetime] = utcnow,
    ) -> None:
        self._seq = 0
        self._global: deque[EventEnvelope] = deque(maxlen=global_buffer_size)
        self._per_op: dict[str, deque[EventEnvelope]] = {}
        self._per_op_size = op_buffer_size
        self._per_op_total = op_buffer_total
        self._per_op_count = 0
        self._subscriptions: list[Subscription] = []
        self._clock = clock

    def publish(self, kind: str, data: Params, *, op: str | None = None) -> EventEnvelope:
        """Создаёт конверт, кладёт в буферы и раздаёт подписчикам."""
        self._seq += 1
        envelope = EventEnvelope(seq=self._seq, ts=self._clock(), kind=kind, op=op, data=dict(data))
        self._global.append(envelope)
        if op is not None:
            buffer = self._per_op.get(op)
            if buffer is None:
                buffer = deque(maxlen=self._per_op_size)
                self._per_op[op] = buffer
            before = len(buffer)
            buffer.append(envelope)
            # maxlen теряет старые события — считаем фактическую длину буфера,
            # иначе счётчик растёт фиктивно и вытесняет буферы живых операций.
            self._per_op_count += len(buffer) - before
            self._evict_op_buffers()
        self._fan_out(envelope)
        return envelope

    def subscribe(self, *, topics: set[str] | None = None) -> Subscription:
        """Новая подписка; `None` — события всех видов, иначе только перечисленные."""
        subscription = Subscription()
        subscription.topics = set(topics) if topics is not None else None
        self._subscriptions.append(subscription)
        return subscription

    def events_since(self, seq: int) -> tuple[list[EventEnvelope], bool]:
        """События после `seq` из общего буфера; `complete` — ложь, если `seq` старше буфера."""
        if not self._global:
            return [], True
        items = [envelope for envelope in self._global if envelope.seq > seq]
        complete = seq >= self._global[0].seq - 1
        return items, complete

    @property
    def first_seq(self) -> int | None:
        """Старейший `seq` в общем буфере; `None`, когда буфер пуст."""
        return self._global[0].seq if self._global else None

    def events_for_op(self, op_id: str, *, after_seq: int = 0) -> list[EventEnvelope]:
        """События одной операции из её кольцевого буфера."""
        buffer = self._per_op.get(op_id)
        if buffer is None:
            return []
        return [envelope for envelope in buffer if envelope.seq > after_seq]

    def subscriber_count(self, topic: str) -> int:
        """Число живых подписчиков, которым интересна тема; для опроса по подписке (NFR-PERF-06)."""
        return sum(
            1
            for subscription in self._subscriptions
            if not subscription.closed and subscription.interested(topic)
        )

    def _fan_out(self, envelope: EventEnvelope) -> None:
        self._subscriptions = [
            subscription for subscription in self._subscriptions if not subscription.closed
        ]
        for subscription in self._subscriptions:
            if subscription.interested(envelope.kind):
                subscription.enqueue(envelope)

    def _evict_op_buffers(self) -> None:
        """При превышении суммарного предела сбрасывает буферы самых старых операций."""
        while self._per_op_count > self._per_op_total and self._per_op:
            oldest_id, oldest = next(iter(self._per_op.items()))
            self._per_op.pop(oldest_id)
            self._per_op_count -= len(oldest)
