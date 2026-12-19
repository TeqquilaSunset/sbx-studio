"""Служба входа в Docker (FR-ONB-04): ``sbx login`` в псевдотерминале, проверка по diagnose.

Одна активная сессия: повторный запуск при активной — код ``login.already_running``
(API отвечает 409). Ожидание — не дольше 5 минут от старта: по истечении статус
``expired``, можно повторить. Вывод терминала проходит через фильтр сокрытия
(NFR-SEC-07) и уходит событиями темы ``login``; появление ссылки входа попадает
в состояние сессии (``authUrl``). Признак результата — завершившийся процесс:
выполняется ``sbx diagnose``, проверка ``authentication`` решает исход
(``authenticated`` или ``failed``); отмена пользователя — ``cancelled``.
Хвост вывода хранится для показа после перезагрузки страницы.

Типы сессии живут здесь (а не в api): пакет api никто не импортирует
(контракт import-linter), а служба собирает конверты событий сама.
"""

from __future__ import annotations

import logging
import threading
import time
import uuid
from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any, Literal

from pydantic import Field

from sbx_studio.sbx.interactive import LoginPty, LoginSource, find_login_url
from sbx_studio.sbx.models import DiagnoseReport
from sbx_studio.shared.models import CamelModel, UtcDateTime, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Params

_logger = logging.getLogger(__name__)

#: Ожидание входа — не дольше 5 минут (FR-ONB-04).
LOGIN_TIMEOUT_SEC = 300.0

#: Сколько последних строк вывода хранится в состоянии сессии (после перезагрузки).
TAIL_LINES = 12

#: Предел транскрипта для поиска ссылки: вывод входа небольшой, хвост не нужен.
TRANSCRIPT_LIMIT_CHARS = 8_000

#: Сколько ждём завершения после Ctrl+C, прежде чем закрыть сессию принудительно.
CANCEL_GRACE_SEC = 2.0

#: Как часто наблюдатель таймаута проверяет дедлайн.
EXPIRY_POLL_SEC = 0.25

#: Тема событий WebSocket (4.8: pty.output и статусы сессии входа).
LOGIN_TOPIC = "login"

LoginStatus = Literal["pending", "authenticated", "failed", "expired", "cancelled"]

#: Проверка отчёта ``sbx diagnose``, отвечающая за вход в Docker.
AUTHENTICATION_CHECK_ID = "authentication"


class LoginSessionInfo(CamelModel):
    """Сессия входа: состояние, ссылка, времена, ошибка и хвост вывода (10.9)."""

    id: str
    status: LoginStatus
    auth_url: str | None = None
    started_at: UtcDateTime
    expires_at: UtcDateTime | None = None
    finished_at: UtcDateTime | None = None
    error: ErrorBody | None = None
    tail: list[str] = Field(default_factory=list)


class LoginService:
    """Ведёт одну сессию входа: терминал, сокрытие, события, результат по diagnose."""

    def __init__(
        self,
        *,
        source: LoginSource,
        diagnose: Callable[[], DiagnoseReport],
        scrubber: SecretScrubber | None = None,
        publish: Callable[[str, Params], object] | None = None,
        clock: Callable[[], datetime] = utcnow,
        timeout_sec: float = LOGIN_TIMEOUT_SEC,
    ) -> None:
        self._source = source
        self._diagnose = diagnose
        self._scrubber = scrubber
        self._publish = publish
        self._clock = clock
        self._timeout_sec = timeout_sec
        self._lock = threading.RLock()
        self._session: LoginSessionInfo | None = None
        self._handle: LoginPty | None = None
        self._transcript = ""
        self._watchdog: threading.Thread | None = None

    # --- чтение состояния ---------------------------------------------------

    def current(self) -> LoginSessionInfo | None:
        """Последняя или активная сессия; входа не было — ``None`` (после перезагрузки)."""
        with self._lock:
            return self._session

    def get(self, session_id: str) -> LoginSessionInfo | None:
        """Сессия по идентификатору; неизвестный — ``None``."""
        with self._lock:
            if self._session is not None and self._session.id == session_id:
                return self._session
            return None

    def reset_state(self) -> None:
        """Сбрасывает сохранённую сессию — после выхода из Docker (T-3.6.5).

        Активная сессия не трогается: ею владеет пользователь. Хранившийся итог
        прежнего входа становится неактуальным, когда вход отозван командой
        ``sbx logout``: интерфейс должен видеть «входа не было».
        """
        with self._lock:
            if self._is_active():
                return
            self._session = None

    # --- жизненный цикл -----------------------------------------------------

    def start(self) -> LoginSessionInfo:
        """Начинает вход; активная сессия — кодированная ошибка ``login.already_running``."""
        with self._lock:
            if self._is_active():
                raise CodeError(
                    ErrorBody(
                        code="login.already_running",
                        params={"id": self._session.id if self._session else ""},
                        technical="a login session is already active",
                    )
                )
            now = self._clock()
            session = LoginSessionInfo(
                id=f"login-{uuid.uuid4().hex[:8]}",
                status="pending",
                started_at=now,
                expires_at=now + timedelta(seconds=self._timeout_sec),
            )
            handle = self._source.open(self._on_output, self._on_exit)
            self._session = session
            self._handle = handle
            self._transcript = ""
            watchdog = threading.Thread(
                target=self._watch_expiry,
                args=(session.id,),
                daemon=True,
                name="login-watchdog",
            )
            self._watchdog = watchdog
        watchdog.start()
        self._publish_state()
        return session

    def send_input(self, session_id: str, text: str) -> None:
        """Отправляет ввод в терминал сессии; ``\\u0003`` — прерывание (Ctrl+C).

        Строки ввода завершаются CR (10.5.5): одиночный ``\\n`` команду не завершает.
        """
        handle = self._require_active_handle(session_id)
        if text == "\u0003":
            handle.ctrl_c()
            return
        handle.write(text if text.endswith("\r") else text + "\r")

    def resize(self, session_id: str, *, cols: int, rows: int) -> None:
        """Меняет размер терминала сессии."""
        handle = self._require_active_handle(session_id)
        handle.resize(rows, cols)

    def cancel(self, session_id: str) -> LoginSessionInfo:
        """Отмена: Ctrl+C, затем закрытие сессии; статус ``cancelled`` (FR-ONB-04)."""
        with self._lock:
            session = self._session
            if session is None or session.id != session_id:
                raise CodeError(ErrorBody(code="login.not_found", params={"id": session_id}))
            if session.status != "pending":
                return session  # повторная отмена завершённой — без изменений
            handle = self._handle
            cancelled = session.model_copy(
                update={"status": "cancelled", "finished_at": self._clock(), "error": None}
            )
            self._session = cancelled
        if handle is not None:
            # Ctrl+C доставляется только в режиме WinPTY (10.5.5); закрытие — запасной путь.
            handle.ctrl_c()
            deadline = time.monotonic() + CANCEL_GRACE_SEC
            while handle.is_alive() and time.monotonic() < deadline:
                time.sleep(0.05)
            handle.close()
        self._publish_state(cancelled)
        return cancelled

    def shutdown(self) -> None:
        """Остановка ядра: активная сессия закрывается, сирот не остаётся (10.5.5)."""
        with self._lock:
            session = self._session
            handle = self._handle
            if session is None or session.status != "pending":
                return
            cancelled = session.model_copy(
                update={"status": "cancelled", "finished_at": self._clock(), "error": None}
            )
            self._session = cancelled
        if handle is not None:
            handle.close()
        self._publish_state(cancelled)

    # --- вывод и завершение сессии ------------------------------------------

    def _on_output(self, chunk: str) -> None:
        """Кусок вывода терминала: сокрытие, хвост, поиск ссылки, событие."""
        hidden = self._scrubber.hide(chunk) if self._scrubber is not None else chunk
        info_dump: dict[str, Any] | None = None
        url_changed = False
        with self._lock:
            session = self._session
            if session is None or session.status != "pending":
                return  # сессия закрыта: поздний вывод не публикуется
            self._transcript = (self._transcript + hidden)[-TRANSCRIPT_LIMIT_CHARS:]
            if session.auth_url is None:
                url = find_login_url(self._transcript)
                if url is not None:
                    session = session.model_copy(update={"auth_url": url})
                    url_changed = True
            lines = [line.rstrip("\r") for line in hidden.split("\n")]
            tail = [line for line in lines if line]
            self._session = session.model_copy(update={"tail": (session.tail + tail)[-TAIL_LINES:]})
            info_dump = self._session.model_dump(mode="json", by_alias=True)
        if info_dump is not None:
            self._emit({"session": info_dump, "text": hidden})
        if url_changed:
            self._publish_state()

    def _on_exit(self, exit_code: int | None) -> None:
        """Процесс завершился сам: исход решает ``sbx diagnose`` (проверка authentication)."""
        with self._lock:
            session = self._session
            if session is None or session.status != "pending":
                return  # отмена или закрытие уже обработаны
            handle = self._handle
        if handle is not None:
            # Последние байты и промпт приходят позже завершения (CH-03): короткая пауза.
            time.sleep(0.2)
        report: DiagnoseReport | None = None
        diagnose_error: str | None = None
        try:
            report = self._diagnose()
        except Exception as error:
            diagnose_error = f"{type(error).__name__}: {error}"
            _logger.warning("login diagnose failed: %s", diagnose_error)
        authenticated = bool(
            report is not None
            and any(
                check.id == AUTHENTICATION_CHECK_ID and check.status == "pass"
                for check in report.checks
            )
        )
        with self._lock:
            session = self._session
            if session is None or session.status != "pending":
                return
            if authenticated:
                finished = session.model_copy(
                    update={"status": "authenticated", "finished_at": self._clock()}
                )
            else:
                finished = session.model_copy(
                    update={
                        "status": "failed",
                        "finished_at": self._clock(),
                        "error": ErrorBody(
                            code="login.failed",
                            params={"exitCode": exit_code},
                            technical=diagnose_error
                            or "authentication check did not pass: sbx diagnose",
                        ),
                    }
                )
            self._session = finished
        self._publish_state(finished)

    def _watch_expiry(self, session_id: str) -> None:
        """Наблюдатель таймаута: 5 минут от старта — статус ``expired`` (FR-ONB-04)."""
        while True:
            with self._lock:
                session = self._session
                if session is None or session.id != session_id or session.status != "pending":
                    return
                expires_at = session.expires_at
            if expires_at is not None and self._clock() >= expires_at:
                self._expire(session_id)
                return
            time.sleep(EXPIRY_POLL_SEC)

    def _expire(self, session_id: str) -> None:
        with self._lock:
            session = self._session
            if session is None or session.id != session_id or session.status != "pending":
                return
            expired = session.model_copy(
                update={
                    "status": "expired",
                    "finished_at": self._clock(),
                    "error": ErrorBody(code="login.expired"),
                }
            )
            self._session = expired
            handle = self._handle
        if handle is not None:
            handle.close()
        self._publish_state(expired)

    # --- вспомогательное ----------------------------------------------------

    def _is_active(self) -> bool:
        return self._session is not None and self._session.status == "pending"

    def _require_active_handle(self, session_id: str) -> LoginPty:
        """Дескриптор активной сессии; нет такой — кодированная ошибка."""
        with self._lock:
            session = self._session
            handle = self._handle
        if session is None or session.id != session_id or handle is None:
            raise CodeError(
                ErrorBody(
                    code="login.not_active",
                    params={"id": session_id},
                    technical="login session is not active",
                )
            )
        if session.status != "pending":
            raise CodeError(
                ErrorBody(
                    code="login.not_active",
                    params={"id": session_id},
                    technical="login session already finished",
                )
            )
        return handle

    def _emit(self, data: dict[str, Any]) -> None:
        if self._publish is None:
            return
        try:
            self._publish(LOGIN_TOPIC, data)
        except Exception:  # сбой публикации не должен ломать сессию
            _logger.exception("login event publish failed")

    def _publish_state(self, info: LoginSessionInfo | None = None) -> None:
        """Событие смены состояния: конверт с LoginSessionInfo без текста терминала."""
        if info is None:
            with self._lock:
                info = self._session
        if info is None:
            return
        self._emit({"session": info.model_dump(mode="json", by_alias=True)})
