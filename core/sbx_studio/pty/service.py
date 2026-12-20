"""Псевдотерминал: сеансы терминала песочницы по идентификатору (FR-SBX-08; T-3.3.1, T-3.3.2).

Вкладка «Терминал» карточки показывает сеанс песочницы прямо в окне приложения:
команда сеанса (``sandboxes/terminal.py``) выполняется в псевдотерминале
(``platform/pty.py``), вывод идёт в интерфейс по WebSocket ``/pty/sessions/{id}``,
ввод и размер идут обратно (10.60). Вывод терминала никуда не журналируется.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import TYPE_CHECKING, Literal, Protocol

from pydantic import Field

from sbx_studio.platform.pty import DEFAULT_COLS, DEFAULT_ROWS
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Params

if TYPE_CHECKING:
    from sbx_studio.pty.source import PtySource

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


class PtyService:
    """Служба сеансов терминала: реестр, источник, подписчики, остановка ядра.

    Скелет контракта: методы поднимают ``system.no_sbx`` с пометкой задачи —
    реализация приходит задачей пакета (T-3.3.1, T-3.3.2).
    """

    def __init__(
        self,
        *,
        client: SbxApi | None,
        source: PtySource | None = None,
        publish: Publish | None = None,
        max_sessions: int = PTY_MAX_SESSIONS,
    ) -> None:
        self._client = client
        self._source = source
        self._publish = publish
        self._max_sessions = max_sessions

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    async def startup(self) -> None:
        """До строки готовности: запоминает цикл событий для колбэков источника."""
        return None

    async def shutdown(self) -> None:
        """Остановка ядра: закрывает все живые сеансы с общим бюджетом времени."""
        return None

    def open(self, sandbox: str, body: PtyOpenBody) -> tuple[PtySessionView, bool]:
        raise _pending("opening a terminal session")

    def list(self, sandbox: str | None = None) -> list[PtySessionView]:
        raise _pending("listing terminal sessions")

    def get(self, session_id: str) -> PtySessionView:
        raise _pending("reading a terminal session")

    def subscribe(self, session_id: str) -> PtySubscription:
        raise _pending("subscribing to terminal output")

    def input(self, session_id: str, data: str) -> None:
        raise _pending("writing terminal input")

    def resize(self, session_id: str, rows: int, cols: int) -> None:
        raise _pending("resizing a terminal session")

    def close(self, session_id: str) -> PtySessionView:
        raise _pending("closing a terminal session")


def _pending(task: str) -> CodeError:
    """Заглушка скелета контракта: реализация приходит задачей пакета."""
    return CodeError(ErrorBody(code="system.no_sbx", technical=f"{task} is not implemented yet"))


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
