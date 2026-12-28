"""Журнал демона: одноразовый хвост и слежение за новыми строками (FR-DIA-03).

Хвост — ``sbx daemon logs -n N``. Слежение — ``sbx daemon logs --follow``,
пока у темы ``daemon.log`` есть подписчики: цикл ведёт процесс сам (поток в
исполнителе), при уходе последнего подписчика завершает дерево именно этого
процесса — событием отмены команды, а не ``cancel_active`` клиента, вокруг
которого идут чтения «Доктора» и операции. Готовый ``SubscriptionPoller``
рассчитан на короткие выборки и для живого потока не годится — цикл повторяет
его манеру: короткие такты ожидания подписчиков, публикации только при них,
сбои без остановки цикла. В демо-режиме слежение не запускается вовсе
(10.12: сети и процессов нет).

Номера строк сквозные по тому, что ядро доставило подписчикам: хвост
оконечен текущим счётчиком слежения (``DaemonLogWatcher.align_tail``), поэтому
строки событий получают большие номера, и интерфейс добавляет только их.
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
from sbx_studio.shared.scrubber import SecretScrubber

if TYPE_CHECKING:
    from sbx_studio.sbx.client import SbxApi
    from sbx_studio.shared.text import Params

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
    """Строка журнала: сквозной номер и текст как есть."""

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


def numbered_tail(lines: list[str], first_line: int, limit: int) -> DaemonLogTail:
    """Собирает хвост: ``truncated`` — вернулось столько строк, сколько просили."""
    numbered = [DaemonLogLine(n=number, text=text) for number, text in enumerate(lines, first_line)]
    return DaemonLogTail(
        lines=numbered,
        first_line=numbered[0].n if numbered else first_line,
        truncated=len(lines) >= limit,
    )


def scrub_daemon_log_line(line: str, scrubber: SecretScrubber | None) -> str:
    """Строка журнала демона после фильтра сокрытия — общая точка для потребителей."""
    if scrubber is None:
        return line
    return scrubber.hide(line)


def read_daemon_log_tail(
    client: SbxApi, limit: int, scrubber: SecretScrubber | None = None
) -> list[str]:
    """Хвост журнала: до ``limit`` строк, каждая проходит фильтр сокрытия.

    Срез до ``limit`` страхует подделку демо-режима: её запись хвоста
    рассчитана на один N.
    """
    lines = client.daemon_logs(limit)[:limit]
    return [scrub_daemon_log_line(line, scrubber) for line in lines]


def daemon_log_tail(
    client: SbxApi, max_lines: int, *, scrubber: SecretScrubber | None = None
) -> DaemonLogTail:
    """Хвост журнала с номерами от 1; строки скрыты переданным фильтром."""
    lines = read_daemon_log_tail(client, max_lines, scrubber)
    return numbered_tail(lines, 1, max_lines)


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
        scrubber: SecretScrubber | None = None,
    ) -> None:
        self._client = client
        self._subscriber_count = subscriber_count
        self._publish = publish
        self._scrubber = scrubber
        self._task: asyncio.Task[None] | None = None
        self._counter = 0
        self._counter_lock = threading.Lock()
        self._cancel: threading.Event | None = None
        self._stopping = False
        self._follow_lock = threading.Lock()

    def align_tail(self, count: int) -> int:
        """Номер первой строки хвоста из ``count`` строк.

        Последняя строка хвоста получает текущий номер счётчика, а следующие
        строки событий — большие: интерфейс добавляет только их. Счётчик не
        идёт назад, пока хвост читается без слежения.
        """
        with self._counter_lock:
            self._counter = max(self._counter, count)
            return self._counter - count + 1

    def start(self) -> None:
        """Запускает цикл; повторный вызов ничего не делает."""
        if self._task is None:
            self._task = asyncio.get_running_loop().create_task(self.run())

    async def stop(self) -> None:
        """Останавливает цикл и завершает дерево потока, если он шёл."""
        with self._follow_lock:
            self._stopping = True
        self._end_follow()
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None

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
                    # Ушли все подписчики: команда завершает своё дерево по событию,
                    # поток в исполнителе после этого заканчивается сам.
                    self._end_follow()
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
        cancel = threading.Event()
        with self._follow_lock:
            self._cancel = cancel
            if self._stopping:
                # Остановка пришлась на промежуток между запуском потока и его работой.
                cancel.set()
        try:
            self._client.daemon_logs_follow(on_output=self._on_output, cancel=cancel)
        except Exception as error:
            _logger.warning("daemon log follow exited: %s: %s", type(error).__name__, error)

    def _end_follow(self) -> None:
        with self._follow_lock:
            if self._cancel is not None:
                self._cancel.set()

    def _on_output(self, stream: str, line: str) -> None:
        del stream  # строки журнала демона идут одним потоком stdout
        with self._counter_lock:
            self._counter += 1
            number = self._counter
        text = scrub_daemon_log_line(line, self._scrubber)
        self._publish(TOPIC_DAEMON_LOG, {"lines": [{"n": number, "text": text}]})
