"""Тесты шины событий: конверты, буферы, подписки, счётчик подписчиков (T-1.4.3)."""

from __future__ import annotations

import asyncio

from sbx_studio.events.bus import (
    GLOBAL_BUFFER_SIZE,
    OP_BUFFER_SIZE,
    EventBus,
    Subscription,
)
from sbx_studio.ops.models import EventEnvelope


def test_publish_returns_envelope_with_increasing_seq() -> None:
    bus = EventBus()
    first = bus.publish("op.updated", {"operation": {"id": "op_1"}}, op="op_1")
    second = bus.publish("notify", {"level": "info", "code": "saved", "params": {}})

    assert first.seq == 1 and second.seq == 2
    assert first.kind == "op.updated" and first.op == "op_1"
    assert second.kind == "notify" and second.op is None
    assert first.ts.tzinfo is not None
    assert second.ts >= first.ts


def test_events_since_and_complete_flag() -> None:
    bus = EventBus(global_buffer_size=5)
    for number in range(10):
        bus.publish("op.log", {"line": number})

    assert bus.first_seq == 6  # общий буфер держит 1000 по умолчанию, здесь — 5

    items, complete = bus.events_since(8)
    assert [envelope.seq for envelope in items] == [9, 10]
    assert complete is True

    items, complete = bus.events_since(0)
    assert [envelope.seq for envelope in items] == [6, 7, 8, 9, 10]
    assert complete is False  # seq старше буфера — клиенту нужен reset

    empty, complete = bus.events_since(10)
    assert empty == [] and complete is True


def test_events_since_on_empty_bus() -> None:
    bus = EventBus()
    items, complete = bus.events_since(42)
    assert items == [] and complete is True


def test_global_buffer_keeps_last_1000() -> None:
    bus = EventBus()  # размер по умолчанию
    for number in range(GLOBAL_BUFFER_SIZE + 100):
        bus.publish("op.log", {"line": number})

    items, complete = bus.events_since(0)
    assert len(items) == GLOBAL_BUFFER_SIZE
    assert items[0].seq == 101
    assert complete is False


def test_per_op_buffer_keeps_last_events() -> None:
    bus = EventBus(op_buffer_size=3)
    for number in range(5):
        bus.publish("op.log", {"line": number}, op="op_a")

    events = bus.events_for_op("op_a")
    assert [envelope.data["line"] for envelope in events] == [2, 3, 4]
    assert bus.events_for_op("op_absent") == []


def test_per_op_count_matches_actual_buffer_length() -> None:
    """Счётчик равен сумме фактических длин буферов: maxlen теряет старые события.

    До правки счётчик рос за каждую публикацию: буфер активной долгой операции
    вытеснялся целиком и догонение по `seq` ломалось.
    """
    bus = EventBus(op_buffer_size=3)
    for number in range(10):
        bus.publish("op.log", {"line": number}, op="op_a")

    assert len(bus._per_op["op_a"]) == 3
    assert bus._per_op_count == 3  # не 10: старые события уже вытеснены maxlen

    bus.publish("op.log", {"line": 99}, op="op_b")
    assert bus._per_op_count == 4  # 3 + 1
    assert bus._per_op_count == sum(len(buffer) for buffer in bus._per_op.values())


def test_per_op_total_cap_evicts_oldest_operation() -> None:
    bus = EventBus(op_buffer_size=OP_BUFFER_SIZE, op_buffer_total=6)
    for number in range(4):
        bus.publish("op.log", {"line": number}, op="op_old")
    for number in range(4):
        bus.publish("op.log", {"line": number}, op="op_new")

    assert bus.events_for_op("op_old") == []  # буфер старой операции вытеснен
    assert len(bus.events_for_op("op_new")) <= OP_BUFFER_SIZE


def test_subscription_topics_filter_delivery() -> None:
    bus = EventBus()
    logs_only = bus.subscribe(topics={"op.log"})
    everything = bus.subscribe()  # без тем — все события

    bus.publish("op.updated", {"operation": {}})
    bus.publish("op.log", {"line": 1})

    assert logs_only.queue.qsize() == 1  # только op.log
    assert everything.queue.qsize() == 2
    assert logs_only.last_seq == 2


def test_topic_all_subscription_receives_everything() -> None:
    bus = EventBus()
    star = bus.subscribe(topics={"*"})
    bus.publish("system.status", {"level": "ok"})
    assert star.queue.qsize() == 1


def test_subscriber_count_counts_interested_only() -> None:
    bus = EventBus()
    assert bus.subscriber_count("op.log") == 0

    everything = bus.subscribe()
    logs = bus.subscribe(topics={"op.log", "notify"})
    updated = bus.subscribe(topics={"op.updated"})

    assert bus.subscriber_count("op.log") == 2  # everything + logs
    assert bus.subscriber_count("op.updated") == 2  # everything + updated
    assert bus.subscriber_count("library.changed") == 1  # только everything

    everything.close()
    logs.close()
    updated.close()
    assert bus.subscriber_count("op.log") == 0


def test_subscription_overflow_marks_slow_client() -> None:
    subscription = Subscription(queue_size=2)
    for number in range(3):
        subscription.enqueue(_envelope(number))

    assert subscription.overflow is True
    assert subscription.queue.qsize() == 2

    subscription.close()
    subscription.enqueue(_envelope(4))  # закрытая подписка молча игнорирует
    assert subscription.queue.qsize() == 2


def test_receive_returns_none_after_close() -> None:
    async def scenario() -> None:
        subscription = Subscription()
        subscription.enqueue(_envelope(1))
        subscription.close()

        first = await subscription.receive()
        assert first is not None and first.seq == 1
        assert await subscription.receive() is None

    asyncio.run(scenario())


def _envelope(seq: int) -> EventEnvelope:
    from sbx_studio.shared.models import utcnow

    return EventEnvelope(seq=seq, ts=utcnow(), kind="op.log", op=None, data={})
