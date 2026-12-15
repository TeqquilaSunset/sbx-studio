"""Опрос ресурсов по подписке: ресурс опрашивается, только пока есть подписчики (NFR-PERF-06).

Единый механизм для всех тем (песочницы — раз в 3 с, входящие разрешения — раз в 5 с,
4.5.7; интервалы задаёт тот, кто собирает ядро). Цикл — задача цикла событий: чтение
ресурса может уходить в поток, публикация в шину остаётся на цикле. Ожидание
подписчиков идёт короткими тактами: первый подписчик получает снимок сразу, дальше
выборки идут не чаще интервала; сбой чтения не останавливает цикл.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from collections.abc import Awaitable, Callable

_logger = logging.getLogger("sbx_studio.polling")

# Такт ожидания подписчиков: снимок уходит сразу после их появления, а не через интервал.
_IDLE_SLICE_SEC = 0.05
# Повторные сбои выборки логируются без трассировки и не чаще раза в минуту.
_FAILURE_LOG_INTERVAL_SEC = 60.0


class SubscriptionPoller:
    """Циклический опрос темы; вызовы считаются и пишутся в журнал ядра."""

    def __init__(
        self,
        topic: str,
        interval: float,
        subscriber_count: Callable[[str], int],
        fetch: Callable[[], Awaitable[None]],
    ) -> None:
        if interval <= 0:
            raise ValueError("interval must be positive")
        self._topic = topic
        self._interval = interval
        self._subscriber_count = subscriber_count
        self._fetch = fetch
        self._task: asyncio.Task[None] | None = None
        self.calls = 0
        self._failures = 0
        self._last_failure_log: float | None = None

    def start(self) -> None:
        """Запускает цикл опроса; повторный вызов ничего не делает."""
        if self._task is None:
            self._task = asyncio.get_running_loop().create_task(self.run())

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None

    async def run(self) -> None:
        """Читает ресурс сразу после появления подписчика, затем не чаще интервала."""
        while True:
            if self._subscriber_count(self._topic) <= 0:
                await self._wait_for_subscribers()
                continue
            await self._fetch_once()
            await asyncio.sleep(self._interval)

    async def _wait_for_subscribers(self) -> None:
        """Спит короткими тактами, пока нет подписчиков (NFR-PERF-06: без вызовов ресурса)."""
        while self._subscriber_count(self._topic) <= 0:
            await asyncio.sleep(_IDLE_SLICE_SEC)

    async def _fetch_once(self) -> None:
        try:
            await self._fetch()
        except asyncio.CancelledError:
            raise
        except Exception as error:
            self._report_failure(error)
            return
        self._failures = 0
        self._last_failure_log = None
        self.calls += 1
        # Счётчик вызовов — в журнале ядра: видно, что опрос идёт только с подписчиками.
        _logger.info("poll tick: topic=%s calls=%d", self._topic, self.calls)

    def _report_failure(self, error: Exception) -> None:
        """Первая ошибка — с трассировкой; дальше предупреждение не чаще раза в минуту."""
        self._failures += 1
        now = time.monotonic()
        if self._failures == 1:
            _logger.exception("poll fetch failed: topic=%s", self._topic)
            self._last_failure_log = now
            return
        if (
            self._last_failure_log is None
            or now - self._last_failure_log >= _FAILURE_LOG_INTERVAL_SEC
        ):
            _logger.warning(
                "poll fetch still failing: topic=%s: %s: %s",
                self._topic,
                type(error).__name__,
                error,
            )
            self._last_failure_log = now
