"""Служба сеансов терминала: реестр, подписки, события, остановка (T-3.3.1, T-3.3.2)."""

from __future__ import annotations

import asyncio
import json
import re
import threading
import time
from collections.abc import Callable, Sequence
from types import SimpleNamespace
from typing import Any, cast

import pytest

from sbx_studio.pty import service as service_module
from sbx_studio.pty.service import (
    MAX_COLS,
    MAX_ROWS,
    MIN_COLS,
    MIN_ROWS,
    PTY_CHANGED_KIND,
    PTY_REPLAY_CHARS,
    PTY_SESSION_LIMIT_CODE,
    PTY_SESSION_NOT_FOUND_CODE,
    PtyOpenBody,
    PtyService,
    PtySubscription,
)
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.text import Params

ID_PATTERN = re.compile(r"pty-[0-9a-f]{12}")


class StubClient:
    """Клиент-заглушка: ``inspect`` отвечает или отказывает по сценарию."""

    def __init__(self, *, missing: Sequence[str] = ()) -> None:
        self.missing = set(missing)
        self.failures: dict[str, CodeError] = {}
        self.inspected: list[str] = []

    def inspect(self, name: str) -> SimpleNamespace:
        self.inspected.append(name)
        if name in self.failures:
            raise self.failures[name]
        if name in self.missing:
            raise SbxError(
                "sbx.demo_no_record",
                {"args": ["inspect", name]},
                "no record for inspect in demo",
            )
        return SimpleNamespace(name=name)


class FakeHandle:
    """Дескриптор с записью вызовов: вывод, завершение и закрытие задаёт тест."""

    def __init__(
        self,
        *,
        rows: int,
        cols: int,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
        close_delay: float = 0.0,
    ) -> None:
        self.calls: list[tuple[object, ...]] = []
        self.alive = True
        self.code: int | None = None
        self.close_delay = close_delay
        self.rows = rows
        self.cols = cols
        self._on_output = on_output
        self._on_exit = on_exit

    def write(self, text: str) -> None:
        self.calls.append(("write", text))

    def ctrl_c(self) -> None:
        self.calls.append(("ctrl_c",))

    def resize(self, rows: int, cols: int) -> None:
        self.calls.append(("resize", rows, cols))
        self.rows = rows
        self.cols = cols

    def close(self) -> None:
        self.calls.append(("close",))
        if self.close_delay:
            time.sleep(self.close_delay)
        self.alive = False

    def is_alive(self) -> bool:
        return self.alive

    def exit_code(self) -> int | None:
        return self.code

    def emit(self, chunk: str) -> None:
        """Кусок вывода от «процесса»."""
        self._on_output(chunk)

    def exit(self, code: int | None = 0) -> None:
        """Завершение «процесса» с кодом."""
        self.alive = False
        self.code = code
        self._on_exit(code)


class FakeSource:
    """Источник с подменными дескрипторами; параметры открытия запоминаются."""

    def __init__(self, *, close_delay: float = 0.0) -> None:
        self.opened: list[tuple[str, str, int, int]] = []
        self.handles: list[FakeHandle] = []
        self.close_delay = close_delay

    def open(
        self,
        sandbox: str,
        session: Any,
        *,
        rows: int,
        cols: int,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> FakeHandle:
        self.opened.append((sandbox, session, rows, cols))
        handle = FakeHandle(
            rows=rows,
            cols=cols,
            on_output=on_output,
            on_exit=on_exit,
            close_delay=self.close_delay,
        )
        self.handles.append(handle)
        return handle


class Events:
    """Запись событий шины: вид и данные."""

    def __init__(self) -> None:
        self.items: list[tuple[str, dict[str, Any]]] = []

    def __call__(self, kind: str, data: Params) -> None:
        self.items.append((kind, dict(data)))


def _service(
    source: FakeSource | None = None,
    *,
    client: StubClient | None = None,
    publish: Events | None = None,
    max_sessions: int = 16,
) -> PtyService:
    return PtyService(
        client=cast(SbxApi, client if client is not None else StubClient()),
        source=source if source is not None else FakeSource(),
        publish=publish,
        max_sessions=max_sessions,
    )


def test_open_and_reopen_returns_existing() -> None:
    source = FakeSource()
    service = _service(source, client=StubClient())

    view, created = service.open("demo", PtyOpenBody(session="shell", rows=24, cols=80))

    assert created
    assert ID_PATTERN.fullmatch(view.id)
    assert view.sandbox == "demo"
    assert view.session == "shell"
    assert view.state == "running"
    assert view.exit_code is None
    assert view.rows == 24
    assert view.cols == 80
    assert view.command == "sbx exec -it demo bash"
    assert view.demo is False
    assert source.opened == [("demo", "shell", 24, 80)]
    assert source.handles[0].calls == []

    again, created_again = service.open("demo", PtyOpenBody(session="shell", rows=50, cols=120))

    assert not created_again
    assert again == view
    assert len(source.handles) == 1
    assert service.get(view.id) == view
    assert service.list("demo") == [view]
    assert service.list("other") == []
    assert service.list() == [view]
    assert source.opened == [("demo", "shell", 24, 80)]


def test_default_source_is_demo_without_prefix() -> None:
    service = PtyService(client=cast(SbxApi, StubClient()))

    view, created = service.open("demo", PtyOpenBody(session="shell"))

    assert created
    assert view.demo is True
    assert view.command == "sbx exec -it demo bash"
    subscription = service.subscribe(view.id)
    assert subscription.replay == "sbx-studio demo shell\r\nbash-5.2$ "
    subscription.close()
    service.close(view.id)


def test_session_limit_and_replacement_at_limit() -> None:
    source = FakeSource()
    service = _service(source, max_sessions=2)
    first, _ = service.open("one", PtyOpenBody(session="shell"))
    service.open("two", PtyOpenBody(session="shell"))

    with pytest.raises(CodeError) as caught:
        service.open("three", PtyOpenBody(session="shell"))

    assert caught.value.body.code == PTY_SESSION_LIMIT_CODE
    assert caught.value.body.params == {"limit": 2}
    assert len(source.opened) == 2

    # Повторное открытие существующего сеанса при пределе не отказ.
    again, created = service.open("one", PtyOpenBody(session="shell"))
    assert not created and again.id == first.id

    # Завершившийся сеанс того же вида заменяется новым, число записей не растёт.
    source.handles[0].exit(0)
    replaced, created = service.open("one", PtyOpenBody(session="shell"))
    assert created
    assert replaced.id != first.id
    assert len(source.opened) == 3
    assert len(service.list()) == 2
    with pytest.raises(CodeError):
        service.get(first.id)


def test_get_subscribe_close_unknown_session() -> None:
    service = _service()
    missing = "pty-000000000000"

    for call in (service.get, service.subscribe, service.close):
        with pytest.raises(CodeError) as caught:
            call(missing)
        assert caught.value.body.code == PTY_SESSION_NOT_FOUND_CODE
        assert caught.value.body.params == {"id": missing}

    # Ввод и размер для неизвестного сеанса молча игнорируются.
    service.input(missing, "ls\r")
    service.resize(missing, 30, 100)


def test_open_missing_sandbox_is_not_found() -> None:
    source = FakeSource()
    client = StubClient(missing=("ghost",))
    service = _service(source, client=client)

    with pytest.raises(CodeError) as caught:
        service.open("ghost", PtyOpenBody())

    assert caught.value.body.code == "sandbox.not_found"
    assert caught.value.body.params == {"name": "ghost"}
    assert client.inspected == ["ghost"]
    assert source.opened == []


def test_open_missing_sandbox_by_cli_detail() -> None:
    source = FakeSource()
    client = StubClient()
    client.failures["phantom"] = CodeError(
        ErrorBody(
            code="sbx.command_failed",
            details=[Issue(code="cli.sandbox_not_found.cause")],
            technical="inspect failed",
            output="error: sandbox 'phantom' not found",
        )
    )
    service = _service(source, client=client)

    with pytest.raises(CodeError) as caught:
        service.open("phantom", PtyOpenBody())

    body = caught.value.body
    assert body.code == "sandbox.not_found"
    assert body.params == {"name": "phantom"}
    assert body.output == "error: sandbox 'phantom' not found"
    assert [detail.code for detail in body.details] == ["cli.sandbox_not_found.cause"]
    assert source.opened == []


def test_open_other_cli_error_propagates() -> None:
    source = FakeSource()
    client = StubClient()
    failure = SbxError("sbx.timeout", {"args": ["inspect"]}, "inspect timed out")
    client.failures["slow"] = failure
    service = _service(source, client=client)

    with pytest.raises(CodeError) as caught:
        service.open("slow", PtyOpenBody())

    assert caught.value is failure
    assert source.opened == []


async def test_subscribe_replay_and_live_output() -> None:
    source = FakeSource()
    service = _service(source)
    view, _ = service.open("demo", PtyOpenBody(session="shell"))
    handle = source.handles[0]
    handle.emit("hello")

    subscription = service.subscribe(view.id)

    assert subscription.replay == "hello"
    handle.emit("wor")
    handle.emit("ld")
    message = await asyncio.wait_for(subscription.receive(), timeout=1.0)
    assert message is not None
    assert json.loads(message) == {"type": "output", "data": "world"}

    subscription.close()
    assert await asyncio.wait_for(subscription.receive(), timeout=1.0) is None


def test_replay_buffer_is_bounded() -> None:
    source = FakeSource()
    service = _service(source)
    view, _ = service.open("demo", PtyOpenBody(session="shell"))
    handle = source.handles[0]
    handle.emit("a" * 40_000)
    handle.emit("b" * 40_000)

    subscription = service.subscribe(view.id)

    assert len(subscription.replay) == PTY_REPLAY_CHARS
    assert subscription.replay == "a" * (PTY_REPLAY_CHARS - 40_000) + "b" * 40_000
    subscription.close()

    other, _ = service.open("other", PtyOpenBody(session="agent"))
    source.handles[1].emit("x" * (PTY_REPLAY_CHARS + 100))
    other_subscription = service.subscribe(other.id)
    assert other_subscription.replay == "x" * PTY_REPLAY_CHARS
    other_subscription.close()


def test_input_resize_and_range_validation() -> None:
    source = FakeSource()
    service = _service(source)
    view, _ = service.open("demo", PtyOpenBody(session="shell", rows=30, cols=100))
    handle = source.handles[0]

    service.input(view.id, "ls\r")
    assert ("write", "ls\r") in handle.calls
    assert view.rows == 30
    assert view.cols == 100

    service.resize(view.id, 40, 120)
    assert ("resize", 40, 120) in handle.calls
    resized = service.get(view.id)
    assert resized.rows == 40
    assert resized.cols == 120

    before = list(handle.calls)
    for rows, cols in (
        (MIN_ROWS - 1, 100),
        (MAX_ROWS + 1, 100),
        (30, MIN_COLS - 1),
        (30, MAX_COLS + 1),
        (0, 0),
        (1000, 1000),
    ):
        service.resize(view.id, rows, cols)
    assert handle.calls == before
    assert service.get(view.id).rows == 40

    service.resize(view.id, MIN_ROWS, MIN_COLS)
    assert service.get(view.id).rows == MIN_ROWS
    assert service.get(view.id).cols == MIN_COLS

    handle.exit(3)
    service.input(view.id, "ignored")
    service.resize(view.id, 50, 50)
    assert ("write", "ignored") not in handle.calls
    assert ("resize", 50, 50) not in handle.calls
    exited = service.get(view.id)
    assert exited.state == "exited"
    assert exited.exit_code == 3
    assert exited.rows == MIN_ROWS


async def test_exit_from_foreign_thread_after_startup() -> None:
    source = FakeSource()
    events = Events()
    service = _service(source, publish=events)
    await service.startup()
    view, _ = service.open("demo", PtyOpenBody(session="shell"))
    handle = source.handles[0]
    subscription = service.subscribe(view.id)

    thread = threading.Thread(target=handle.exit, args=(7,))
    thread.start()
    thread.join()

    message = await asyncio.wait_for(subscription.receive(), timeout=2.0)
    assert message is not None
    assert json.loads(message) == {"type": "exit", "code": 7}
    current = service.get(view.id)
    assert current.state == "exited"
    assert current.exit_code == 7
    assert await asyncio.wait_for(subscription.receive(), timeout=1.0) is None
    assert [kind for kind, _ in events.items] == [PTY_CHANGED_KIND, PTY_CHANGED_KIND]


async def test_exit_from_foreign_thread_without_startup() -> None:
    source = FakeSource()
    service = _service(source)
    view, _ = service.open("demo", PtyOpenBody(session="shell"))
    handle = source.handles[0]
    subscription = service.subscribe(view.id)

    thread = threading.Thread(target=handle.exit, args=(5,))
    thread.start()
    thread.join()

    message = await asyncio.wait_for(subscription.receive(), timeout=2.0)
    assert message is not None
    assert json.loads(message) == {"type": "exit", "code": 5}
    assert service.get(view.id).exit_code == 5


def test_exited_session_replaced_and_old_subscription_closed() -> None:
    source = FakeSource()
    service = _service(source)
    view, _ = service.open("demo", PtyOpenBody(session="shell"))
    handle = source.handles[0]
    old_subscription = service.subscribe(view.id)
    handle.exit(0)

    exited_subscription = service.subscribe(view.id)
    exit_message = asyncio.run(exited_subscription.receive())
    assert json.loads(exit_message or "null") == {"type": "exit", "code": 0}
    exited_subscription.close()

    replaced, created = service.open("demo", PtyOpenBody(session="shell"))

    assert created
    assert replaced.id != view.id
    assert service.list("demo") == [replaced]
    with pytest.raises(CodeError):
        service.get(view.id)
    assert asyncio.run(old_subscription.receive()) is None


async def test_close_removes_session_and_closes_subscribers() -> None:
    source = FakeSource()
    events = Events()
    service = _service(source, publish=events)
    view, _ = service.open("demo", PtyOpenBody(session="shell"))
    handle = source.handles[0]
    subscription = service.subscribe(view.id)
    handle.emit("pending")

    closed = service.close(view.id)

    assert closed.id == view.id
    assert closed.state == "running"
    actions = [call[0] for call in handle.calls]
    assert actions == ["ctrl_c", "close"]
    assert service.list() == []
    with pytest.raises(CodeError):
        service.get(view.id)
    assert await asyncio.wait_for(subscription.receive(), timeout=1.0) is None
    assert events.items[-1] == (
        PTY_CHANGED_KIND,
        {
            "sessionId": view.id,
            "sandbox": "demo",
            "session": "shell",
            "state": "running",
        },
    )


def test_publish_pty_changed_on_open_exit_close() -> None:
    source = FakeSource()
    events = Events()
    service = _service(source, publish=events)
    view, _ = service.open("demo", PtyOpenBody(session="shell"))

    assert events.items == [
        (
            PTY_CHANGED_KIND,
            {"sessionId": view.id, "sandbox": "demo", "session": "shell", "state": "running"},
        )
    ]

    source.handles[0].exit(0)
    assert events.items[-1] == (
        PTY_CHANGED_KIND,
        {"sessionId": view.id, "sandbox": "demo", "session": "shell", "state": "exited"},
    )

    service.close(view.id)
    assert events.items[-1] == (
        PTY_CHANGED_KIND,
        {"sessionId": view.id, "sandbox": "demo", "session": "shell", "state": "exited"},
    )

    other, _ = service.open("other", PtyOpenBody(session="agent"))
    service.close(other.id)
    assert events.items[-1] == (
        PTY_CHANGED_KIND,
        {"sessionId": other.id, "sandbox": "other", "session": "agent", "state": "running"},
    )


async def test_shutdown_closes_live_handles() -> None:
    source = FakeSource()
    service = _service(source)
    await service.startup()
    service.open("one", PtyOpenBody(session="shell"))
    service.open("two", PtyOpenBody(session="agent"))
    service.open("three", PtyOpenBody(session="shell"))
    source.handles[2].exit(1)
    await asyncio.sleep(0)

    await service.shutdown()

    assert ("close",) in source.handles[0].calls
    assert ("close",) in source.handles[1].calls
    assert ("close",) not in source.handles[2].calls


async def test_shutdown_respects_time_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(service_module, "PTY_SHUTDOWN_BUDGET_S", 0.05)
    source = FakeSource(close_delay=0.3)
    service = _service(source)
    service.open("one", PtyOpenBody(session="shell"))
    service.open("two", PtyOpenBody(session="shell"))

    started = time.monotonic()
    await service.shutdown()
    elapsed = time.monotonic() - started

    assert elapsed < 0.25
    for handle in source.handles:
        assert ("close",) in handle.calls


async def test_output_chunks_coalesce_and_split(monkeypatch: pytest.MonkeyPatch) -> None:
    source = FakeSource()
    service = _service(source)
    await service.startup()
    view, _ = service.open("demo", PtyOpenBody(session="shell"))
    handle = source.handles[0]
    subscription = service.subscribe(view.id)

    handle.emit("a")
    handle.emit("b")
    handle.emit("c")
    coalesced = await asyncio.wait_for(subscription.receive(), timeout=1.0)
    assert json.loads(coalesced or "null") == {"type": "output", "data": "abc"}

    monkeypatch.setattr(service_module, "PTY_OUTPUT_CHUNK_CHARS", 4)
    monkeypatch.setattr(service_module, "PTY_OUTPUT_FLUSH_MS", 1)
    other, _ = service.open("other", PtyOpenBody(session="agent"))
    other_handle = source.handles[1]
    other_subscription = service.subscribe(other.id)
    other_handle.emit("abcdef")
    first = await asyncio.wait_for(other_subscription.receive(), timeout=1.0)
    second = await asyncio.wait_for(other_subscription.receive(), timeout=1.0)
    assert json.loads(first or "null") == {"type": "output", "data": "abcd"}
    assert json.loads(second or "null") == {"type": "output", "data": "ef"}
    other_subscription.close()


async def test_overflow_when_queue_longer_than_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(service_module, "PTY_SLOW_CLIENT_LIMIT", 2)
    source = FakeSource()
    service = _service(source)
    view, _ = service.open("demo", PtyOpenBody(session="shell"))
    handle = source.handles[0]
    subscription: PtySubscription = service.subscribe(view.id)

    handle.emit("a")
    handle.emit("b")
    assert not subscription.overflow

    handle.emit("c")
    assert subscription.overflow
    subscription.close()
