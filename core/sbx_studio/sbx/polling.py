"""Опрос по подписке (NFR-PERF-06): ресурс опрашивается, только пока есть подписчики.

Интервалы из 4.5.7: список песочниц - раз в 3 с, входящие разрешения - раз в 5 с.
Каждый вызов счётчиком пишется в журнал ядра (логгер ``sbx_studio.polling``).
Цикл - фоновый поток; шаг цикла и решения о вызове вынесены в ``_tick``,
который тестируется с подменой времени.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable

#: Интервал опроса списка песочниц.
INTERVAL_SANDBOXES_S = 3.0
#: Интервал опроса входящих разрешений.
INTERVAL_APPROVALS_S = 5.0

#: Шаг фонового цикла: частота проверки подписчиков (сам вызов не чаще интервала).
LOOP_STEP_S = 0.1

logger = logging.getLogger("sbx_studio.polling")


class SubscriptionPoller:
    """Опрашивает ресурс, пока есть подписчики; между вызовами выдерживает интервал.

    ``subscriber_count`` — число подключённых клиентов; ``fetch`` — чтение ресурса.
    Оба передаются вызываемыми, чтобы источник подписчиков оставался у владельца.
    """

    def __init__(
        self,
        topic: str,
        interval: float,
        subscriber_count: Callable[[], int],
        fetch: Callable[[], None],
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if interval <= 0:
            raise ValueError("interval must be positive")
        self._topic = topic
        self._interval = interval
        self._subscriber_count = subscriber_count
        self._fetch = fetch
        self._clock = clock
        self._last_fetch: float | None = None
        self._call_count = 0
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

    @property
    def topic(self) -> str:
        return self._topic

    @property
    def call_count(self) -> int:
        return self._call_count

    # --- жизненный цикл ------------------------------------------------------

    def start(self) -> None:
        """Запускает фоновый цикл; повторный вызов ничего не делает."""
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._loop, name=f"poll-{self._topic}", daemon=True)
        self._thread.start()
        logger.info("poller %s started with interval %.1fs", self._topic, self._interval)

    def stop(self, timeout: float = 2.0) -> None:
        """Останавливает фоновый цикл и дожидается потока."""
        self._stop_event.set()
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=timeout)
        self._thread = None
        logger.info("poller %s stopped after %d calls", self._topic, self._call_count)

    def _loop(self) -> None:
        while not self._stop_event.is_set():
            self._tick()
            self._stop_event.wait(LOOP_STEP_S)

    # --- решение о вызове ----------------------------------------------------

    def _tick(self) -> None:
        """Один шаг: вызов, если есть подписчики и истёк интервал с прошлого вызова."""
        if self._subscriber_count() <= 0:
            return
        now = self._clock()
        if self._last_fetch is not None and now - self._last_fetch < self._interval:
            return
        self._last_fetch = now
        self._call_count += 1
        logger.info("poll %s: call #%d", self._topic, self._call_count)
        try:
            self._fetch()
        except Exception:
            # Сбой чтения не останавливает опрос: следующая попытка по интервалу.
            logger.exception("poll %s: fetch failed", self._topic)
