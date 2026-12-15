"""Опрос ресурсов по подписке: ресурс опрашивается, только пока есть подписчики (NFR-PERF-06).

Единый механизм для всех тем (песочницы — раз в 3 с, входящие разрешения — раз в 5 с,
4.5.7; интервалы задаёт тот, кто собирает ядро). Цикл — задача цикла событий: чтение
ресурса может уходить в поток, публикация в шину остаётся на цикле. Первый подписчик
получает данные сразу, дальше — не чаще интервала; сбой чтения не останавливает цикл.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Awaitable, Callable

_logger = logging.getLogger("sbx_studio.polling")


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
                # Без подписчиков — только сон: ни одного вызова ресурса (NFR-PERF-06).
                await asyncio.sleep(self._interval)
                continue
            try:
                await self._fetch()
            except asyncio.CancelledError:
                raise
            except Exception:
                _logger.exception("poll fetch failed: topic=%s", self._topic)
                await asyncio.sleep(self._interval)
                continue
            self.calls += 1
            # Счётчик вызовов — в журнале ядра: видно, что опрос идёт только с подписчиками.
            _logger.info("poll tick: topic=%s calls=%d", self._topic, self.calls)
            await asyncio.sleep(self._interval)
