"""Журнал демона: одноразовый хвост и слежение за новыми строками (FR-DIA-03).

Хвост — ``sbx daemon logs -n N`` с нумерацией окна ответа. Слежение —
``sbx daemon logs --follow``, пока у темы ``daemon.log`` есть подписчики:
цикл ведёт процесс сам (поток в исполнителе), при уходе последнего
подписчика завершает дерево процессов, чтобы процесс не оставался сиротой.
Готовый ``SubscriptionPoller`` рассчитан на короткие выборки и для живого
потока не годится — цикл повторяет его манеру: короткие такты ожидания
подписчиков, публикации только при них, сбои без остановки цикла.
В демо-режиме слежение не запускается вовсе (10.12: сети и процессов нет).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import threading
from collections.abc import Callable
from typing import TYPE_CHECKING

from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Params

if TYPE_CHECKING:
    from sbx_studio.sbx.client import SbxApi

_logger = logging.getLogger("sbx_studio.diagnostics.daemon_logs")

#: Тема событий WebSocket с новыми строками журнала демона.
TOPIC_DAEMON_LOG = "daemon.log"

#: Хвост по умолчанию и предел строк (контракт GET /system/daemon-logs).
DEFAULT_TAIL_LINES = 1000
MAX_TAIL_LINES = 100_000

#: Такт ожидания подписчиков — как в SubscriptionPoller: снимок уходит сразу.
_IDLE_SLICE_SEC = 0.05
#: Такт контроля подписчиков при живом потоке.
_WATCH_SLICE_SEC = 0.2
#: Пауза перед перезапуском оборвавшегося потока (подписчики остались).
_RESTART_DELAY_SEC = 1.0


class DaemonLogLine(CamelModel):
    """Строка журнала: номер в окне ответа и текст как есть."""

    n: int
    text: str


class DaemonLogTail(CamelModel):
    """Хвост журнала демона: строки окна, его первая строка и метка усечения."""

    lines: list[DaemonLogLine]
    first_line: int
    truncated: bool


def clamp_tail_lines(value: int | None) -> int:
    """Предел хвоста: 1..MAX_TAIL_LINES, умолчание — DEFAULT_TAIL_LINES."""
    if value is None:
        return DEFAULT_TAIL_LINES
    return max(1, min(value, MAX_TAIL_LINES))


def daemon_log_tail(client: SbxApi, max_lines: int) -> DaemonLogTail:
    """Хвост журнала; ``truncated`` — вернулось столько строк, сколько просили.

    Нумерация — по окну ответа: абсолютные номера в журнале неизвестны,
    окно всегда начинается с первой строки ответа. Срез до ``max_lines``
    страхует подделку демо-режима: её запись хвоста рассчитана на один N.
    """
    lines = client.daemon_logs(max_lines)[:max_lines]
    numbered = [DaemonLogLine(n=number, text=text) for number, text in enumerate(lines, 1)]
    return DaemonLogTail(
        lines=numbered,
        first_line=numbered[0].n if numbered else 1,
        truncated=len(lines) >= max_lines,
    )


def daemon_tail_unavailable(technical: str) -> CodeError:
    """Ошибка «журнал недоступен»: клиента sbx нет (ограниченный режим)."""
    return CodeError(
        ErrorBody(
            code="daemon_logs.unavailable",
            technical=technical,
        )
    )


class DaemonLogWatcher:
    """Слежение за журналом демона: один поток ``--follow`` на тему событий.

    Публикации уходят через переданный ``publish`` (мост маршалит их на цикл
    событий из любого потока). Подписчики считаются переданным
    ``subscriber_count`` — так цикл знает, что поток никому больше не нужен.
    """

    def __init__(
        self,
        client: SbxApi,
        *,
        subscriber_count: Callable[[str], int],
        publish: Callable[[str, Params], object],
    ) -> None:
        self._client = client
        self._subscriber_count = subscriber_count
        self._publish = publish
        self._task: asyncio.Task[None] | None = None
        self._counter = 0
        self._counter_lock = threading.Lock()

    def start(self) -> None:
        """Запускает цикл; повторный вызов ничего не делает."""
        if self._task is None:
            self._task = asyncio.get_running_loop().create_task(self.run())

    async def stop(self) -> None:
        """Останавливает цикл и завершает дерево потока, если он шёл."""
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None
        # Поток живёт в исполнителе: задачей его не отменить, завершает отмена дерева.
        self._client.cancel_active()

    async def run(self) -> None:
        """Держит поток ``--follow``, пока теме есть подписчики (NFR-PERF-06)."""
        loop = asyncio.get_running_loop()
        while True:
            if self._subscriber_count(TOPIC_DAEMON_LOG) <= 0:
                await asyncio.sleep(_IDLE_SLICE_SEC)
                continue
            follow = loop.run_in_executor(None, self._follow)
            while not follow.done():
                if self._subscriber_count(TOPIC_DAEMON_LOG) <= 0:
                    # Ушли все подписчики: дерево процесса завершает cancel_active,
                    # поток в исполнителе после этого заканчивается сам.
                    self._client.cancel_active()
                    break
                await asyncio.sleep(_WATCH_SLICE_SEC)
            try:
                await follow
            except asyncio.CancelledError:
                raise
            except Exception as error:  # сбой потока не останавливает цикл
                _logger.warning("daemon log follow failed: %s: %s", type(error).__name__, error)
            if self._subscriber_count(TOPIC_DAEMON_LOG) <= 0:
                continue
            # Поток оборвался, а подписчики есть: короткая пауза и перезапуск.
            await asyncio.sleep(_RESTART_DELAY_SEC)

    def _follow(self) -> None:
        """Блокирующий вызов ``--follow``; живёт в потоке-исполнителе."""
        try:
            self._client.daemon_logs_follow(on_output=self._on_output)
        except Exception as error:
            _logger.warning("daemon log follow exited: %s: %s", type(error).__name__, error)

    def _on_output(self, stream: str, line: str) -> None:
        del stream  # строки журнала демона идут одним потоком stdout
        with self._counter_lock:
            self._counter += 1
            number = self._counter
        self._publish(TOPIC_DAEMON_LOG, {"lines": [{"n": number, "text": line}]})
