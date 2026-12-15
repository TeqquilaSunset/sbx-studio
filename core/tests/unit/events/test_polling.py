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


async def test_first_fetch_is_immediate_after_subscriber_appears() -> None:
    """Первый подписчик получает снимок сразу, без ожидания интервала (NFR-PERF-06).

    До правки цикл без подписчиков спал полный интервал: с рабочим интервалом
    в 3 секунды первый снимок запаздывал до интервала (ревью P3).
    """
    interval = 1.0  # заведомо больше горизонта ожидания теста
    counts = {"sandboxes.updated": 0}
    stamps: list[float] = []

    async def fetch() -> None:
        stamps.append(asyncio.get_running_loop().time())

    poller = SubscriptionPoller(
        "sandboxes.updated", interval, lambda topic: counts.get(topic, 0), fetch
    )
    poller.start()
    await asyncio.sleep(0.05)
    assert stamps == []  # подписчиков нет — чтения нет

    counts["sandboxes.updated"] = 1
    # Ожидание подписчиков идёт короткими тактами: снимок уходит сразу после
    # появления, а не через интервал.
    await asyncio.sleep(0.3)
    assert len(stamps) == 1
    await poller.stop()


async def test_fetches_are_spaced_by_interval() -> None:
    """Пока подписчик есть, чтения идут не чаще интервала."""
    counts = {"approvals.updated": 1}

    async def fetch() -> None:
        pass

    poller = SubscriptionPoller(
        "approvals.updated", INTERVAL * 4, lambda topic: counts.get(topic, 0), fetch
    )
    poller.start()
    await asyncio.sleep(INTERVAL)
    assert poller.calls == 1  # первое чтение сразу
    await asyncio.sleep(INTERVAL)
    assert poller.calls == 1  # раньше интервала второго не было
    await asyncio.sleep(INTERVAL * 4)
    assert poller.calls >= 2
    await poller.stop()


async def test_zero_interval_is_rejected() -> None:
    """Интервал опроса должен быть положительным."""
    counts = {"op.log": 1}

    async def fetch() -> None:
        pass

    with pytest.raises(ValueError):
        SubscriptionPoller("op.log", 0, lambda topic: counts.get(topic, 0), fetch)


async def test_repeated_fetch_failures_are_not_spammed(
    caplog: pytest.LogCaptureFixture, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Постоянный сбой: трассировка один раз, дальше предупреждение не чаще раза в минуту."""
    from sbx_studio.events import polling as polling_module

    counts = {"broken.topic": 1}

    async def failing() -> None:
        raise RuntimeError("boom")

    poller = SubscriptionPoller(
        "broken.topic", INTERVAL, lambda topic: counts.get(topic, 0), failing
    )
    # Минуту сжимаем в микро-диапазон: интервал предупреждений не зависит от времени,
    # проверяем лишь, что на много сбоев приходится мало записей.
    monkeypatch.setattr(polling_module, "_FAILURE_LOG_INTERVAL_SEC", 999.0)
    with caplog.at_level(logging.INFO, logger="sbx_studio.polling"):
        poller.start()
        await asyncio.sleep(INTERVAL * 10)
        await poller.stop()

    records = [record for record in caplog.records if record.name == "sbx_studio.polling"]
    failures = [
        record
        for record in records
        if "still failing" in record.getMessage() or "failed" in record.getMessage()
    ]
    assert len(failures) >= 1
    assert len(failures) <= 2  # первая с трассировкой + не более одного предупреждения
    assert failures[0].exc_info is not None  # первая ошибка — с трассировкой
    for record in failures[1:]:
        assert record.exc_info is None  # повторные — без трассировки


async def test_recovery_after_failures_resets_reporting(caplog: pytest.LogCaptureFixture) -> None:
    """После удачной выборки следующий сбой снова логируется с трассировкой."""
    counts = {"flaky.topic": 1}
    attempts = {"n": 0}

    async def flaky() -> None:
        attempts["n"] += 1
        if attempts["n"] % 2 == 1:
            raise RuntimeError("boom")

    poller = SubscriptionPoller("flaky.topic", INTERVAL, lambda topic: counts.get(topic, 0), flaky)
    with caplog.at_level(logging.INFO, logger="sbx_studio.polling"):
        poller.start()
        await asyncio.sleep(INTERVAL * 8)
        await poller.stop()

    assert poller.calls == attempts["n"] - (attempts["n"] + 1) // 2
    traced = [record for record in caplog.records if record.exc_info]
    assert len(traced) >= 2  # каждый новый сбой после успеха — с трассировкой
