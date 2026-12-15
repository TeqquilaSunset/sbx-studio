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


class _FollowClient:
    """Подмена клиента для слежения: поток строк до отмены дерева."""

    def __init__(self) -> None:
        self.started = threading.Event()
        self.cancel_calls = 0
        self._cancel_requested = threading.Event()

    def daemon_logs_follow(self, *, on_output: Any = None) -> None:
        self.started.set()
        if on_output is not None:
            on_output("stdout", "line one")
            on_output("stdout", "line two")
        while not self._cancel_requested.is_set():
            time.sleep(0.01)
        # Как настоящий клиент: после отмены команда завершается как отменённая.

    def cancel_active(self) -> int:
        self.cancel_calls += 1
        self._cancel_requested.set()
        return 1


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

    # Подписчики ушли: дерево потока завершается, публикаций больше нет.
    subscribers["count"] = 0
    await _wait_until(lambda: client.cancel_calls == 1)
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task

    kinds = [kind for kind, _data in received]
    assert set(kinds) == {TOPIC_DAEMON_LOG}
    first = received[0][1]
    second = received[1][1]
    assert first["lines"] == [{"n": 1, "text": "line one"}]
    assert second["lines"] == [{"n": 2, "text": "line two"}]
    # Повторная отмена на остановке не требуется и не ломает ничего.
    assert client.cancel_calls == 1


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
    assert client.cancel_calls == 1
