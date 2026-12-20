"""Псевдотерминал: сеансы терминала песочницы по идентификатору (FR-SBX-08; T-3.3.1, T-3.3.2).

Вкладка «Терминал» карточки показывает сеанс песочницы прямо в окне приложения:
команда сеанса (``sandboxes/terminal.py``) выполняется в псевдотерминале
(``platform/pty.py``), вывод идёт в интерфейс по WebSocket ``/pty/sessions/{id}``,
ввод и размер идут обратно (10.60). Вывод терминала никуда не журналируется.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import secrets
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Literal, Protocol, cast

from pydantic import Field

from sbx_studio.platform.pty import DEFAULT_COLS, DEFAULT_ROWS
from sbx_studio.pty.source import DemoTerminalSource, SbxTerminalSource
from sbx_studio.sandboxes.terminal import client_prefix, connection_command
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Params

if TYPE_CHECKING:
    from sbx_studio.pty.source import PtyHandle, PtySource

logger = logging.getLogger(__name__)

#: Вид сеанса — тот же, что у внешнего окна терминала (`TerminalSession`).
PtySessionKind = Literal["agent", "shell", "opencode"]

#: Сеанс работает или процесс завершился (код выхода — в карточке).
PtyState = Literal["running", "exited"]

#: Сколько сеансов может быть открыто одновременно.
PTY_MAX_SESSIONS = 16
#: Повтор при переподключении: столько последних символов вывода хранится.
PTY_REPLAY_CHARS = 65_536
#: Сообщение клиента длиннее — соединение закрывается кодом 1009.
PTY_INPUT_LIMIT_CHARS = 65_536
#: Живой вывод склеивается в сообщения не крупнее (символов).
PTY_OUTPUT_CHUNK_CHARS = 262_144
#: Такт склейки живого вывода: сообщения не чаще, чем раз в столько миллисекунд.
PTY_OUTPUT_FLUSH_MS = 16
#: Очередь подписчика длиннее — соединение закрывается кодом 1013.
PTY_SLOW_CLIENT_LIMIT = 2_000
#: Общий бюджет закрытия всех сеансов при остановке ядра.
PTY_SHUTDOWN_BUDGET_S = 2.0
MIN_ROWS = 2
MAX_ROWS = 200
MIN_COLS = 2
MAX_COLS = 500

# --- коды ошибок ---
PTY_SESSION_NOT_FOUND_CODE = "pty.session_not_found"
PTY_SESSION_LIMIT_CODE = "pty.session_limit"

#: Коды: нет песочницы или сеанса — 404; предел сеансов — 409; остальные — 503.
NOT_FOUND_CODES = frozenset({PTY_SESSION_NOT_FOUND_CODE, "sandbox.not_found"})
CONFLICT_CODES = frozenset({PTY_SESSION_LIMIT_CODE})

#: Публикация события в шину ядра: конверт собирает шина, возврат не нужен.
Publish = Callable[[str, Params], object]

#: Вид события об изменении списка сеансов (10.60).
PTY_CHANGED_KIND = "pty.changed"

#: Подробность ошибки CLI «песочницы нет» (как в ``api/sandboxes.py``).
MISSING_DETAIL_CODE = "cli.sandbox_not_found.cause"


class PtySessionView(CamelModel):
    """Сеанс терминала: идентификатор, песочница, вид, состояние и размер."""

    id: str
    sandbox: str
    session: PtySessionKind
    state: PtyState
    exit_code: int | None = None
    rows: int
    cols: int
    command: str
    demo: bool = False


class PtyOpenBody(CamelModel):
    """Тело POST /sandboxes/{name}/pty: вид сеанса и начальный размер терминала."""

    session: PtySessionKind = "agent"
    rows: int = Field(default=DEFAULT_ROWS, ge=MIN_ROWS, le=MAX_ROWS)
    cols: int = Field(default=DEFAULT_COLS, ge=MIN_COLS, le=MAX_COLS)


class PtySubscription(Protocol):
    """Подписка на вывод сеанса: повтор буфера и поток готовых сообщений (JSON-строки)."""

    @property
    def replay(self) -> str: ...

    @property
    def overflow(self) -> bool: ...

    async def receive(self) -> str | None: ...

    def close(self) -> None: ...


class PtyControl(Protocol):
    """Стык службы псевдотерминала для маршрутов и соединения."""

    def require_client(self) -> SbxApi: ...

    def open(self, sandbox: str, body: PtyOpenBody) -> tuple[PtySessionView, bool]:
        """Открыть сеанс; ``True`` — сеанс создан, ``False`` — вернулся существующий."""

    def list(self, sandbox: str | None = None) -> list[PtySessionView]: ...

    def get(self, session_id: str) -> PtySessionView: ...

    def subscribe(self, session_id: str) -> PtySubscription: ...

    def input(self, session_id: str, data: str) -> None: ...

    def resize(self, session_id: str, rows: int, cols: int) -> None: ...

    def close(self, session_id: str) -> PtySessionView: ...


@dataclass
class _Session:
    """Запись сеанса в реестре службы."""

    id: str
    sandbox: str
    session: PtySessionKind
    rows: int
    cols: int
    command: str
    demo: bool
    handle: PtyHandle | None = None
    state: PtyState = "running"
    exit_code: int | None = None
    replay: deque[str] = field(default_factory=deque)
    replay_chars: int = 0
    subscribers: set[_Subscription] = field(default_factory=set)
    closed: bool = False

    def append_output(self, chunk: str) -> None:
        """Добавляет кусок вывода в кольцевой буфер повтора (≤ ``PTY_REPLAY_CHARS``)."""
        self.replay.append(chunk)
        self.replay_chars += len(chunk)
        while self.replay_chars > PTY_REPLAY_CHARS and self.replay:
            head = self.replay[0]
            excess = self.replay_chars - PTY_REPLAY_CHARS
            if len(head) <= excess:
                self.replay.popleft()
                self.replay_chars -= len(head)
            else:
                self.replay[0] = head[excess:]
                self.replay_chars -= excess

    def replay_text(self) -> str:
        """Весь сохранённый вывод сеанса для повтора при подключении."""
        return "".join(self.replay)


#: Сентинел «ждать события» в результате ``_Subscription._next_locked``.
_WAIT = object()


class _Subscription:
    """Подписка на сеанс: буфер повтора, очередь живого вывода, склейка сообщений."""

    def __init__(
        self,
        service: PtyService,
        record: _Session,
        *,
        replay: str,
        exited: bool,
        exit_code: int | None,
    ) -> None:
        self._service = service
        self._record = record
        self._replay = replay
        self._lock = threading.Lock()
        self._chunks: deque[str] = deque()
        self._queued_chars = 0
        self._flush_deadline: float | None = None
        self._exit_pending = exited
        self._exit_code = exit_code
        self._closed = False
        self._done = False
        self._loop: asyncio.AbstractEventLoop | None = None
        self._event: asyncio.Event | None = None
        try:
            self._loop = asyncio.get_running_loop()
            self._event = asyncio.Event()
        except RuntimeError:
            pass

    @property
    def replay(self) -> str:
        return self._replay

    @property
    def overflow(self) -> bool:
        with self._lock:
            return len(self._chunks) > PTY_SLOW_CLIENT_LIMIT

    async def receive(self) -> str | None:
        """Готовое JSON-сообщение вывода или завершения; ``None`` — подписка закрыта."""
        loop = asyncio.get_running_loop()
        if self._loop is None:
            with self._lock:
                if self._loop is None:
                    self._loop = loop
                    self._event = asyncio.Event()
        event = self._event
        if event is None:  # pragma: no cover — выставлен вместе с циклом
            event = asyncio.Event()
            self._event = event
            self._loop = loop
        while True:
            with self._lock:
                event.clear()
                message, delay = self._next_locked()
            if message is not _WAIT:
                return cast(str | None, message)
            if delay is None:
                await event.wait()
            else:
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(event.wait(), timeout=delay)

    def close(self) -> None:
        """Закрыть подписку: приём прекращается, подписка снимается с сеанса."""
        with self._lock:
            self._closed = True
        self._wake()
        self._service._forget_subscriber(self._record, self)

    def _notify_output(self, chunk: str) -> None:
        with self._lock:
            if self._closed or self._done:
                return
            if not self._chunks:
                self._flush_deadline = time.monotonic() + PTY_OUTPUT_FLUSH_MS / 1000.0
            self._chunks.append(chunk)
            self._queued_chars += len(chunk)
        self._wake()

    def _notify_exit(self, code: int | None) -> None:
        with self._lock:
            if self._closed or self._done:
                return
            self._exit_pending = True
            self._exit_code = code
        self._wake()

    def _notify_closed(self) -> None:
        with self._lock:
            self._closed = True
        self._wake()

    def _wake(self) -> None:
        loop = self._loop
        event = self._event
        if loop is None or event is None or loop.is_closed():
            return
        # Цикл мог закрыться во время остановки — будить некого.
        with contextlib.suppress(RuntimeError):
            loop.call_soon_threadsafe(event.set)

    def _next_locked(self) -> tuple[object, float | None]:
        """Следующее сообщение или ожидание: ``(_WAIT, задержка до склейки | None)``."""
        if self._done:
            return None, None
        if self._closed:
            self._done = True
            self._chunks.clear()
            self._queued_chars = 0
            self._exit_pending = False
            self._flush_deadline = None
            return None, None
        now = time.monotonic()
        if self._chunks:
            if self._flush_deadline is None:
                self._flush_deadline = now + PTY_OUTPUT_FLUSH_MS / 1000.0
            ready = (
                self._exit_pending
                or self._flush_deadline <= now
                or self._queued_chars >= PTY_OUTPUT_CHUNK_CHARS
            )
            if ready:
                data = self._take_output_locked()
                if self._chunks:
                    self._flush_deadline = now + PTY_OUTPUT_FLUSH_MS / 1000.0
                else:
                    self._flush_deadline = None
                return (
                    json.dumps({"type": "output", "data": data}, ensure_ascii=False),
                    None,
                )
            return _WAIT, max(0.0, self._flush_deadline - now)
        if self._exit_pending:
            self._exit_pending = False
            self._done = True
            return (
                json.dumps({"type": "exit", "code": self._exit_code}, ensure_ascii=False),
                None,
            )
        return _WAIT, None

    def _take_output_locked(self) -> str:
        """Забирает из очереди до ``PTY_OUTPUT_CHUNK_CHARS`` символов."""
        parts: list[str] = []
        total = 0
        while self._chunks and total < PTY_OUTPUT_CHUNK_CHARS:
            chunk = self._chunks[0]
            room = PTY_OUTPUT_CHUNK_CHARS - total
            if len(chunk) <= room:
                self._chunks.popleft()
                parts.append(chunk)
                total += len(chunk)
            else:
                parts.append(chunk[:room])
                self._chunks[0] = chunk[room:]
                total += room
                break
        self._queued_chars = max(0, self._queued_chars - total)
        return "".join(parts)


class PtyService:
    """Служба сеансов терминала: реестр, источник, подписчики, остановка ядра."""

    def __init__(
        self,
        *,
        client: SbxApi | None,
        source: PtySource | None = None,
        publish: Publish | None = None,
        max_sessions: int = PTY_MAX_SESSIONS,
    ) -> None:
        self._client = client
        if source is None:
            if client is not None and client_prefix(client) is not None:
                source = SbxTerminalSource(client)
            else:
                source = DemoTerminalSource()
        self._source: PtySource = source
        self._demo = isinstance(source, DemoTerminalSource)
        self._publish = publish
        self._max_sessions = max_sessions
        self._lock = threading.RLock()
        self._sessions: dict[str, _Session] = {}
        self._pending = 0
        self._loop: asyncio.AbstractEventLoop | None = None

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    async def startup(self) -> None:
        """До строки готовности: запоминает цикл событий для колбэков источника."""
        self._loop = asyncio.get_running_loop()

    async def shutdown(self) -> None:
        """Остановка ядра: закрывает все живые сеансы с общим бюджетом времени."""
        with self._lock:
            handles: list[PtyHandle] = []
            for record in self._sessions.values():
                if record.state == "running" and record.handle is not None:
                    handles.append(record.handle)
        if not handles:
            return
        closes = [asyncio.to_thread(handle.close) for handle in handles]
        try:
            await asyncio.wait_for(
                asyncio.gather(*closes, return_exceptions=True),
                timeout=PTY_SHUTDOWN_BUDGET_S,
            )
        except TimeoutError:
            logger.debug("pty shutdown budget exceeded: %d sessions closing", len(handles))
        except Exception:
            logger.debug("pty shutdown failed", exc_info=True)

    def open(self, sandbox: str, body: PtyOpenBody) -> tuple[PtySessionView, bool]:
        client = self.require_client()
        try:
            client.inspect(sandbox)
        except CodeError as error:
            if not _is_sandbox_not_found(error):
                raise
            raise _sandbox_not_found_error(sandbox, error) from error

        kind = body.session
        record = _Session(
            id=f"pty-{secrets.token_hex(6)}",
            sandbox=sandbox,
            session=kind,
            rows=body.rows,
            cols=body.cols,
            command=connection_command(sandbox, kind),
            demo=self._demo,
        )
        with self._lock:
            existing = self._find_pair_locked(sandbox, kind)
            if existing is not None and existing.state == "running":
                return _view(existing), False
            replacing = existing
            count = len(self._sessions) + self._pending + 1
            if replacing is not None:
                count -= 1
            if count > self._max_sessions:
                raise CodeError(
                    ErrorBody(
                        code=PTY_SESSION_LIMIT_CODE,
                        params={"limit": self._max_sessions},
                        technical=f"at most {self._max_sessions} terminal sessions",
                    )
                )
            self._pending += 1

        try:
            handle = self._source.open(
                sandbox,
                kind,
                rows=body.rows,
                cols=body.cols,
                on_output=lambda chunk: self._dispatch_output(record, chunk),
                on_exit=lambda code: self._dispatch_exit(record, code),
            )
        except BaseException:
            with self._lock:
                self._pending -= 1
            raise

        old_subscribers: list[_Subscription] = []
        with self._lock:
            record.handle = handle
            self._pending -= 1
            if replacing is not None and self._sessions.get(replacing.id) is replacing:
                del self._sessions[replacing.id]
                replacing.closed = True
                old_subscribers = list(replacing.subscribers)
                replacing.subscribers.clear()
            self._sessions[record.id] = record
            view = _view(record)
        for subscriber in old_subscribers:
            subscriber._notify_closed()
        logger.info("pty session opened: %s sandbox=%s session=%s", record.id, sandbox, kind)
        self._publish_changed(record)
        return view, True

    def list(self, sandbox: str | None = None) -> list[PtySessionView]:
        with self._lock:
            return [
                _view(record)
                for record in self._sessions.values()
                if sandbox is None or record.sandbox == sandbox
            ]

    def get(self, session_id: str) -> PtySessionView:
        with self._lock:
            record = self._sessions.get(session_id)
            if record is None:
                raise _session_not_found_error(session_id)
            return _view(record)

    def subscribe(self, session_id: str) -> PtySubscription:
        with self._lock:
            record = self._sessions.get(session_id)
            if record is None:
                raise _session_not_found_error(session_id)
            subscription = _Subscription(
                self,
                record,
                replay=record.replay_text(),
                exited=record.state == "exited",
                exit_code=record.exit_code,
            )
            record.subscribers.add(subscription)
            return subscription

    def input(self, session_id: str, data: str) -> None:
        with self._lock:
            record = self._sessions.get(session_id)
            if record is None or record.state != "running" or record.handle is None:
                return
            handle = record.handle
        try:
            handle.write(data)
        except Exception:
            logger.debug("pty write failed: session=%s", session_id, exc_info=True)

    def resize(self, session_id: str, rows: int, cols: int) -> None:
        if not (MIN_ROWS <= rows <= MAX_ROWS and MIN_COLS <= cols <= MAX_COLS):
            return
        with self._lock:
            record = self._sessions.get(session_id)
            if record is None or record.state != "running" or record.handle is None:
                return
            handle = record.handle
        try:
            handle.resize(rows, cols)
        except Exception:
            logger.debug("pty resize failed: session=%s", session_id, exc_info=True)
            return
        with self._lock:
            record.rows = rows
            record.cols = cols

    def close(self, session_id: str) -> PtySessionView:
        with self._lock:
            record = self._sessions.get(session_id)
            if record is None:
                raise _session_not_found_error(session_id)
            del self._sessions[session_id]
            record.closed = True
            subscribers = list(record.subscribers)
            record.subscribers.clear()
            handle = record.handle
            view = _view(record)
        if handle is not None:
            try:
                handle.ctrl_c()
            except Exception:
                logger.debug("pty ctrl_c failed: session=%s", session_id, exc_info=True)
            try:
                handle.close()
            except Exception:
                logger.debug("pty close failed: session=%s", session_id, exc_info=True)
        for subscriber in subscribers:
            subscriber._notify_closed()
        logger.info("pty session closed: %s sandbox=%s", record.id, record.sandbox)
        self._publish_changed(record)
        return view

    def _find_pair_locked(self, sandbox: str, kind: PtySessionKind) -> _Session | None:
        for record in self._sessions.values():
            if record.sandbox == sandbox and record.session == kind:
                return record
        return None

    def _forget_subscriber(self, record: _Session, subscription: _Subscription) -> None:
        with self._lock:
            record.subscribers.discard(subscription)

    def _dispatch_output(self, record: _Session, chunk: str) -> None:
        loop = self._loop
        if loop is not None and not loop.is_closed():
            if _running_loop() is loop:
                self._deliver_output(record, chunk)
                return
            try:
                loop.call_soon_threadsafe(self._deliver_output, record, chunk)
                return
            except RuntimeError:
                pass
        self._deliver_output(record, chunk)

    def _dispatch_exit(self, record: _Session, code: int | None) -> None:
        loop = self._loop
        if loop is not None and not loop.is_closed():
            if _running_loop() is loop:
                self._deliver_exit(record, code)
                return
            try:
                loop.call_soon_threadsafe(self._deliver_exit, record, code)
                return
            except RuntimeError:
                pass
        self._deliver_exit(record, code)

    def _deliver_output(self, record: _Session, chunk: str) -> None:
        if not chunk:
            return
        with self._lock:
            if record.closed:
                return
            record.append_output(chunk)
            subscribers = list(record.subscribers)
        for subscriber in subscribers:
            subscriber._notify_output(chunk)

    def _deliver_exit(self, record: _Session, code: int | None) -> None:
        with self._lock:
            if record.closed or record.state == "exited":
                return
            record.state = "exited"
            record.exit_code = code
            registered = self._sessions.get(record.id) is record
            subscribers = list(record.subscribers)
        if not registered:
            return
        for subscriber in subscribers:
            subscriber._notify_exit(code)
        logger.info("pty session exited: %s sandbox=%s code=%s", record.id, record.sandbox, code)
        self._publish_changed(record)

    def _publish_changed(self, record: _Session) -> None:
        if self._publish is None:
            return
        self._publish(PTY_CHANGED_KIND, _changed_params(record))


def _running_loop() -> asyncio.AbstractEventLoop | None:
    """Цикл текущего потока; из чужого потока — ``None``."""
    try:
        return asyncio.get_running_loop()
    except RuntimeError:
        return None


def _changed_params(record: _Session) -> Params:
    data: dict[str, Any] = {
        "sessionId": record.id,
        "sandbox": record.sandbox,
        "session": record.session,
        "state": record.state,
    }
    return cast(Params, data)


def _view(record: _Session) -> PtySessionView:
    return PtySessionView(
        id=record.id,
        sandbox=record.sandbox,
        session=record.session,
        state=record.state,
        exit_code=record.exit_code,
        rows=record.rows,
        cols=record.cols,
        command=record.command,
        demo=record.demo,
    )


def _is_sandbox_not_found(error: CodeError) -> bool:
    if error.body.code == "sbx.demo_no_record":
        return True
    return any(detail.code == MISSING_DETAIL_CODE for detail in error.body.details)


def _sandbox_not_found_error(name: str, error: CodeError) -> CodeError:
    body = error.body
    return CodeError(
        ErrorBody(
            code="sandbox.not_found",
            params={"name": name},
            technical=body.technical,
            details=list(body.details),
            hints=list(body.hints),
            output=body.output,
        )
    )


def _session_not_found_error(session_id: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code=PTY_SESSION_NOT_FOUND_CODE,
            params={"id": session_id},
            technical="terminal session not found",
        )
    )


__all__ = [
    "CONFLICT_CODES",
    "MAX_COLS",
    "MAX_ROWS",
    "MIN_COLS",
    "MIN_ROWS",
    "NOT_FOUND_CODES",
    "PTY_CHANGED_KIND",
    "PTY_INPUT_LIMIT_CHARS",
    "PTY_MAX_SESSIONS",
    "PTY_OUTPUT_CHUNK_CHARS",
    "PTY_OUTPUT_FLUSH_MS",
    "PTY_REPLAY_CHARS",
    "PTY_SESSION_LIMIT_CODE",
    "PTY_SESSION_NOT_FOUND_CODE",
    "PTY_SHUTDOWN_BUDGET_S",
    "PTY_SLOW_CLIENT_LIMIT",
    "PtyControl",
    "PtyOpenBody",
    "PtyService",
    "PtySessionKind",
    "PtySessionView",
    "PtyState",
    "PtySubscription",
    "Publish",
]
