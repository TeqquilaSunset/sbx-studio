"""Тесты опроса по подписке: ресурс опрашивается, только пока есть подписчики (NFR-PERF-06)."""

from __future__ import annotations

import asyncio
import logging

import pytest

from sbx_studio.events.polling import SubscriptionPoller

INTERVAL = 0.02


async def test_poller_fetches_only_while_subscribed() -> None:
    """Пока subscriber_count > 0 — вызовы идут; без подписчиков — нет."""
    counts = {"sandboxes.changed": 1}
    fetches = 0

    async def fetch() -> None:
        nonlocal fetches
        fetches += 1

    poller = SubscriptionPoller(
        "sandboxes.changed", INTERVAL, lambda topic: counts.get(topic, 0), fetch
    )
    poller.start()
    await asyncio.sleep(INTERVAL * 5)
    while_polling = fetches
    assert while_polling > 0  # подписчик есть — ресурс опрашивается

    counts["sandboxes.changed"] = 0
    fetches = 0
    await asyncio.sleep(INTERVAL * 5)
    assert fetches == 0  # подписчиков нет — опрос остановился

    counts["sandboxes.changed"] = 1
    await asyncio.sleep(INTERVAL * 5)
    assert fetches > 0  # подписка вернулась — опрос возобновился
    await poller.stop()


async def test_poller_counts_calls_and_logs_topic(caplog: pytest.LogCaptureFixture) -> None:
    """Счётчик вызовов пишется в журнал ядра: тема и число вызовов."""
    counts = {"approvals.changed": 1}
    calls = {"n": 0}

    async def fetch() -> None:
        calls["n"] += 1

    poller = SubscriptionPoller(
        "approvals.changed", INTERVAL, lambda topic: counts.get(topic, 0), fetch
    )
    with caplog.at_level(logging.INFO, logger="sbx_studio.polling"):
        poller.start()
        await asyncio.sleep(INTERVAL * 5)
        await poller.stop()

    assert poller.calls == calls["n"] > 0
    records = [record for record in caplog.records if record.name == "sbx_studio.polling"]
    assert records
    assert all("approvals.changed" in record.getMessage() for record in records)
    assert any(f"calls={poller.calls}" in record.getMessage() for record in records)


async def test_fetch_failure_does_not_stop_polling() -> None:
    """Ошибка ресурса не останавливает цикл; вызов не считается удачным."""
    counts = {"system.status": 1}
    attempts = {"n": 0}

    async def failing() -> None:
        attempts["n"] += 1
        if attempts["n"] == 1:
            raise RuntimeError("boom")

    poller = SubscriptionPoller(
        "system.status", INTERVAL, lambda topic: counts.get(topic, 0), failing
    )
    poller.start()
    await asyncio.sleep(INTERVAL * 8)
    await poller.stop()

    assert attempts["n"] >= 2  # после первой ошибки цикл продолжился
    assert poller.calls == attempts["n"] - 1  # неудачный вызов не в счёт


async def test_stop_cancels_loop() -> None:
    """После stop опрос не возобновляется, даже если подписчики остались."""
    counts = {"op.log": 1}
    fetches = 0

    async def fetch() -> None:
        nonlocal fetches
        fetches += 1

    poller = SubscriptionPoller("op.log", INTERVAL, lambda topic: counts.get(topic, 0), fetch)
    poller.start()
    await asyncio.sleep(INTERVAL * 3)
    assert fetches > 0

    await poller.stop()
    fetches = 0
    await asyncio.sleep(INTERVAL * 4)
    assert fetches == 0
