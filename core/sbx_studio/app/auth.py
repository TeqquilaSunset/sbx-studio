"""Пропуски и сеансы в памяти ядра: билеты, cookie-сеансы, ограничение попыток.

Раздел 10.3.3 (два пропуска) и 10.4.1 (обмен билета). Всё живёт в памяти:
после перезапуска ядра нужен новый билет.
"""

from __future__ import annotations

import base64
import hmac
import secrets
import threading
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta

from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber

TICKET_TTL_SEC = 60
SESSION_TTL_SEC = 12 * 60 * 60
MAX_ATTEMPTS_PER_MINUTE = 10
ATTEMPT_WINDOW_SEC = 60.0


def new_token() -> str:
    """Случайные 256 бит в base64url без паддинга — 43 символа."""
    return base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode("ascii")


@dataclass
class Session:
    """Сеанс после обмена билета; живёт 12 часов с продлением при активности."""

    token: str
    expires_at: datetime


class AuthService:
    """Билеты и сеансы; секреты регистрируются в фильтре сокрытия журналов."""

    def __init__(
        self,
        bootstrap: str,
        *,
        scrubber: SecretScrubber,
        now: Callable[[], datetime] = utcnow,
        ticket_ttl_sec: float = TICKET_TTL_SEC,
        session_ttl_sec: float = SESSION_TTL_SEC,
        max_attempts: int = MAX_ATTEMPTS_PER_MINUTE,
        attempt_window_sec: float = ATTEMPT_WINDOW_SEC,
    ) -> None:
        self._bootstrap = bootstrap
        self._scrubber = scrubber
        self._now = now
        self._ticket_ttl = timedelta(seconds=ticket_ttl_sec)
        self._session_ttl = timedelta(seconds=session_ttl_sec)
        self._max_attempts = max_attempts
        self._attempt_window = attempt_window_sec
        self._lock = threading.Lock()
        self._tickets: dict[str, datetime] = {}  # билет -> момент истечения
        self._sessions: dict[str, datetime] = {}  # сеанс -> момент истечения
        self._attempts: deque[datetime] = deque()
        scrubber.register(bootstrap)

    def bootstrap_matches(self, provided: str | None) -> bool:
        """Сравнение пропуска запуска за постоянное время."""
        if not provided:
            return False
        return hmac.compare_digest(provided, self._bootstrap)

    def issue_ticket(self) -> str:
        """Новый одноразовый билет на 60 секунд."""
        ticket = new_token()
        with self._lock:
            self._drop_expired()
            self._tickets[ticket] = self._now() + self._ticket_ttl
        self._scrubber.register(ticket)
        return ticket

    def register_attempt(self) -> bool:
        """Отмечает попытку обмена билета; `False`, когда лимит исчерпан (10 в минуту)."""
        with self._lock:
            moment = self._now()
            deadline = moment - timedelta(seconds=self._attempt_window)
            while self._attempts and self._attempts[0] <= deadline:
                self._attempts.popleft()
            exceeded = len(self._attempts) >= self._max_attempts
            self._attempts.append(moment)
            return not exceeded

    def consume_ticket(self, ticket: str | None) -> Session | None:
        """Обмен билета на сеанс: билет существует, не использован и не истёк."""
        if not ticket:
            return None
        with self._lock:
            expires = self._tickets.pop(ticket, None)
            if expires is None or self._now() > expires:
                return None
        return self._open_session()

    def authenticate(self, cookie_value: str | None) -> Session | None:
        """Сеанс по cookie с продлением при активности; просроченный удаляется."""
        if not cookie_value:
            return None
        with self._lock:
            expires = self._sessions.get(cookie_value)
            if expires is None:
                return None
            moment = self._now()
            if moment > expires:
                del self._sessions[cookie_value]
                return None
            self._sessions[cookie_value] = moment + self._session_ttl
            return Session(token=cookie_value, expires_at=moment + self._session_ttl)

    def revoke(self, cookie_value: str | None) -> None:
        """Отзывает сеанс (выход из интерфейса)."""
        if not cookie_value:
            return
        with self._lock:
            self._sessions.pop(cookie_value, None)
        self._scrubber.forget(cookie_value)

    def _open_session(self) -> Session:
        session = Session(token=new_token(), expires_at=self._now() + self._session_ttl)
        with self._lock:
            self._sessions[session.token] = session.expires_at
        self._scrubber.register(session.token)
        return session

    def _drop_expired(self) -> None:
        # Вызывается под замком; чистит истёкшие билеты, чтобы память не росла.
        moment = self._now()
        expired = [ticket for ticket, deadline in self._tickets.items() if moment > deadline]
        for ticket in expired:
            del self._tickets[ticket]
            self._scrubber.forget(ticket)
