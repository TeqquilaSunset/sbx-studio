"""SubscriptionPoller (T-1.3.6, NFR-PERF-06): подмена времени, подписчики, счётчик."""

from __future__ import annotations

import logging
import time

import pytest

from sbx_studio.sbx.polling import (
    INTERVAL_APPROVALS_S,
    INTERVAL_SANDBOXES_S,
    SubscriptionPoller,
)


class FakeClock:
    """Подменяемое монотонное время: сдвигается вручную."""

    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def test_no_subscribers_means_no_calls() -> None:
    clock = FakeClock()
    calls: list[int] = []
    poller = SubscriptionPoller(
        "sandboxes", INTERVAL_SANDBOXES_S, lambda: 0, lambda: calls.append(1), clock=clock
    )

    for _ in range(10):
        clock.advance(60)
        poller._tick()

    assert calls == []
    assert poller.call_count == 0


def test_subscriber_gets_first_call_immediately_then_not_often_than_interval() -> None:
    clock = FakeClock()
    calls: list[float] = []
    poller = SubscriptionPoller(
        "sandboxes", INTERVAL_SANDBOXES_S, lambda: 1, lambda: calls.append(clock()), clock=clock
    )

    poller._tick()  # первый вызов сразу после появления подписчика
    assert len(calls) == 1

    clock.advance(2.0)  # меньше интервала
    poller._tick()
    assert len(calls) == 1  # не чаще одного раза в 3 с

    clock.advance(1.5)  # суммарно 3,5 с от прошлого вызова
    poller._tick()
    assert len(calls) == 2
    assert calls[1] - calls[0] >= INTERVAL_SANDBOXES_S


def test_polling_resumes_after_subscribers_return() -> None:
    clock = FakeClock()
    calls: list[int] = []
    subscribers = [1]
    poller = SubscriptionPoller(
        "sandboxes",
        INTERVAL_SANDBOXES_S,
        lambda: subscribers[0],
        lambda: calls.append(1),
        clock=clock,
    )

    poller._tick()
    subscribers[0] = 0
    clock.advance(10)
    poller._tick()
    assert len(calls) == 1

    subscribers[0] = 2  # подписчики вернулись после долгого перерыва
    poller._tick()
    assert len(calls) == 2


def test_fetch_failure_does_not_stop_polling(caplog: pytest.LogCaptureFixture) -> None:
    clock = FakeClock()
    attempts: list[int] = []

    def failing_fetch() -> None:
        attempts.append(1)
        raise RuntimeError("daemon is down")

    poller = SubscriptionPoller(
        "sandboxes", INTERVAL_SANDBOXES_S, lambda: 1, failing_fetch, clock=clock
    )

    with caplog.at_level(logging.INFO, logger="sbx_studio.polling"):
        poller._tick()
        clock.advance(INTERVAL_SANDBOXES_S)
        poller._tick()

    assert len(attempts) == 2  # сбой не остановил опрос
    messages = [record.getMessage() for record in caplog.records]
    assert any("call #1" in message for message in messages)
    assert any("call #2" in message for message in messages)
    assert any("fetch failed" in message for message in messages)


def test_call_counter_is_written_to_core_journal(caplog: pytest.LogCaptureFixture) -> None:
    """NFR-PERF-06: счётчик вызовов CLI — в журнале ядра (логгер sbx_studio.polling)."""
    clock = FakeClock()
    poller = SubscriptionPoller(
        "approvals", INTERVAL_APPROVALS_S, lambda: 1, lambda: None, clock=clock
    )

    with caplog.at_level(logging.INFO, logger="sbx_studio.polling"):
        poller._tick()
        clock.advance(INTERVAL_APPROVALS_S)
        poller._tick()

    records = [record for record in caplog.records if record.name == "sbx_studio.polling"]
    assert any("call #1" in record.getMessage() for record in records)
    assert any("call #2" in record.getMessage() for record in records)
    assert poller.call_count == 2


def test_background_thread_polls_while_subscribed() -> None:
    calls: list[int] = []
    subscribers = [1]
    poller = SubscriptionPoller(
        "sandboxes",
        0.05,
        lambda: subscribers[0],
        lambda: calls.append(1),
        clock=time.monotonic,
    )

    poller.start()
    time.sleep(0.35)
    poller.stop()

    count_while_running = len(calls)
    time.sleep(0.2)
    assert 1 <= count_while_running <= 10
    assert len(calls) == count_while_running  # после остановки вызовов нет


def test_background_thread_stops_when_unsubscribed() -> None:
    calls: list[int] = []
    poller = SubscriptionPoller("sandboxes", 0.05, lambda: 0, lambda: calls.append(1))

    poller.start()
    time.sleep(0.3)
    poller.stop()

    assert calls == []


def test_stop_is_safe_without_start_and_double_start() -> None:
    poller = SubscriptionPoller("sandboxes", 0.05, lambda: 1, lambda: None)

    poller.stop()  # остановка без запуска не падает
    poller.start()
    poller.start()  # повторный запуск не создаёт второй цикл
    poller.stop()
    assert poller.call_count >= 0


def test_invalid_interval_is_rejected() -> None:
    with pytest.raises(ValueError):
        SubscriptionPoller("sandboxes", 0, lambda: 1, lambda: None)


def test_interval_constants_match_the_documented_values() -> None:
    assert INTERVAL_SANDBOXES_S == 3.0
    assert INTERVAL_APPROVALS_S == 5.0
