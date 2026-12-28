"""Хвост журнала демона и слежение: нумерация, пределы, отмена дерева."""

from __future__ import annotations

import asyncio
import contextlib
import threading
import time
from typing import Any, cast

from sbx_studio.diagnostics.daemon_logs import (
    TOPIC_DAEMON_LOG,
    DaemonLogWatcher,
    clamp_tail_lines,
    daemon_log_tail,
)
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.scrubber import MASK, SecretScrubber


class _TailClient:
    """Подмена клиента: отдаёт заданные строки; предел не ограничивает."""

    def __init__(self, lines: list[str]) -> None:
        self.lines = lines

    def daemon_logs(self, limit: int = 100, *, on_output: Any = None) -> list[str]:
        return self.lines[:limit]


def test_clamp_tail_lines() -> None:
    assert clamp_tail_lines(None) == 1000
    assert clamp_tail_lines(0) == 1
    assert clamp_tail_lines(-5) == 1
    assert clamp_tail_lines(42) == 42
    assert clamp_tail_lines(200_000) == 100_000


def test_tail_numbering_and_truncation() -> None:
    client = _TailClient(["a", "b", "c"])
    tail = daemon_log_tail(cast(SbxApi, client), 5)
    assert [(line.n, line.text) for line in tail.lines] == [(1, "a"), (2, "b"), (3, "c")]
    assert tail.first_line == 1
    assert tail.truncated is False


def test_tail_truncated_when_limit_reached() -> None:
    tail = daemon_log_tail(cast(SbxApi, _TailClient(["a", "b"])), 2)
    assert tail.truncated is True
    assert tail.first_line == 1


def test_tail_empty_keeps_first_line() -> None:
    tail = daemon_log_tail(cast(SbxApi, _TailClient([])), 10)
    assert tail.lines == []
    assert tail.first_line == 1
    assert tail.truncated is False


def test_tail_models_serialize_camel_case() -> None:
    tail = daemon_log_tail(cast(SbxApi, _TailClient(["x"])), 1)
    assert tail.model_dump(mode="json", by_alias=True) == {
        "lines": [{"n": 1, "text": "x"}],
        "firstLine": 1,
        "truncated": True,
    }
    assert isinstance(tail, CamelModel)


def test_tail_hides_authorization_secret() -> None:
    scrubber = SecretScrubber()
    tail = daemon_log_tail(
        cast(SbxApi, _TailClient(["Authorization: Basic dXNlcjpwYXNz", "plain line"])),
        5,
        scrubber=scrubber,
    )
    assert [line.text for line in tail.lines] == [
        f"Authorization: Basic {MASK}",
        "plain line",
    ]
    assert "dXNlcjpwYXNz" not in tail.model_dump_json(by_alias=True)


class _FollowClient:
    """Подмена клиента для слежения: поток строк до события отмены своей команды."""

    def __init__(self) -> None:
        self.started = threading.Event()
        self.cancel_events = 0
        self._cancel = threading.Event()

    def daemon_logs_follow(
        self, *, on_output: Any = None, cancel: threading.Event | None = None
    ) -> None:
        self.started.set()
        if on_output is not None:
            on_output("stdout", "line one")
            on_output("stdout", "line two")
        # Как настоящий клиент: команда живёт, пока не установят её собственное событие.
        while cancel is not None and not cancel.is_set():
            time.sleep(0.01)
        self._cancel.set()

    def finished(self) -> bool:
        return self._cancel.is_set()


async def _wait_until(condition: Any, timeout: float = 3.0) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        if time.monotonic() >= deadline:
            raise AssertionError("condition not reached in time")
        await asyncio.sleep(0.01)


async def test_watcher_publishes_lines_and_cancels_tree() -> None:
    client = _FollowClient()
    subscribers = {"count": 1}
    received: list[tuple[str, Any]] = []
    watcher = DaemonLogWatcher(
        cast(SbxApi, client),
        subscriber_count=lambda topic: subscribers["count"],
        publish=lambda kind, data: received.append((kind, data)),
    )
    task = asyncio.create_task(watcher.run())
    await _wait_until(client.started.is_set)
    await _wait_until(lambda: len(received) == 2)

    # Подписчики ушли: своё дерево команды завершается по событию, публикаций больше нет.
    subscribers["count"] = 0
    await _wait_until(client.finished)
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task

    kinds = [kind for kind, _data in received]
    assert set(kinds) == {TOPIC_DAEMON_LOG}
    first = received[0][1]
    second = received[1][1]
    assert first["lines"] == [{"n": 1, "text": "line one"}]
    assert second["lines"] == [{"n": 2, "text": "line two"}]


def test_align_tail_ends_at_counter() -> None:
    """Хвост оконечен счётчиком: события продолжают номера последних строк."""
    watcher = DaemonLogWatcher(
        cast(SbxApi, _FollowClient()),
        subscriber_count=lambda _topic: 0,
        publish=lambda _kind, _data: None,
    )
    assert watcher.align_tail(3) == 1  # счётчик пуст: номера 1-3
    watcher._on_output("stdout", "new")  # событие получает следующий номер — 4
    assert watcher.align_tail(2) == 3  # хвост из двух строк: номера 3-4
    assert watcher.align_tail(5) == 1  # длиннее счётчика: номера 1-5
    watcher._on_output("stdout", "next")
    assert watcher.align_tail(1) == 6  # счётчик подтянут хвостом: следующее событие — 6


def test_watcher_hides_secret_line_in_events() -> None:
    received: list[tuple[str, Any]] = []
    watcher = DaemonLogWatcher(
        cast(SbxApi, _FollowClient()),
        subscriber_count=lambda _topic: 0,
        publish=lambda kind, data: received.append((kind, data)),
        scrubber=SecretScrubber(),
    )

    watcher._on_output("stdout", "Authorization: Bearer abc")

    assert received == [
        (TOPIC_DAEMON_LOG, {"lines": [{"n": 1, "text": f"Authorization: Bearer {MASK}"}]})
    ]


async def test_watcher_stop_cancels_tree() -> None:
    client = _FollowClient()
    subscribers = {"count": 1}
    watcher = DaemonLogWatcher(
        cast(SbxApi, client),
        subscriber_count=lambda topic: subscribers["count"],
        publish=lambda kind, data: None,
    )
    watcher.start()
    await _wait_until(client.started.is_set)
    await watcher.stop()
    await _wait_until(client.finished)


async def test_watcher_stop_before_follow_leaves_no_orphan() -> None:
    """Остановка без живого потока ничего не ждёт; поздний поток гасится сразу."""
    client = _FollowClient()
    watcher = DaemonLogWatcher(
        cast(SbxApi, client),
        subscriber_count=lambda _topic: 0,
        publish=lambda _kind, _data: None,
    )
    watcher.start()
    await asyncio.sleep(0.06)  # цикл ждёт подписчиков, потока нет
    await watcher.stop()
    assert not client.started.is_set()
