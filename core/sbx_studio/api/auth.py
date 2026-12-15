"""Вход: выдача билета, обмен билета на cookie, сведения о сеансе, выход.

Разделы 10.3.3 и 10.4.1; отказы — таблица 10.4.2 и NFR-SEC-02. Пределы времени
жизни билета и сеанса (60 секунд, 12 часов) продублированы здесь константами
службы пропусков в корне композиции.
"""

from __future__ import annotations

from fastapi import APIRouter, Response

from sbx_studio.api.deps import BootstrapDep, SessionDep, StateDep
from sbx_studio.api.errors import ApiError
from sbx_studio.api.security import SESSION_COOKIE
from sbx_studio.shared.models import CamelModel, UtcDateTime

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


class TicketRequest(CamelModel):
    """Тело обмена билета: билет из фрагмента адреса."""

    ticket: str


class TicketOut(CamelModel):
    """Новый билет для повторного подключения (10.3.3)."""

    ticket: str
    ticket_ttl_sec: int = 60


class SessionInfo(CamelModel):
    """Состояние сеанса текущего cookie."""

    authenticated: bool
    expires_at: UtcDateTime


@router.post("/tickets", response_model=TicketOut)
def issue_ticket(state: StateDep, _bootstrap: BootstrapDep) -> TicketOut:
    """Новый билет; нужен пропуск запуска — им пользуется оболочка при переподключении."""
    return TicketOut(ticket=state.auth.issue_ticket())


@router.post("/session", status_code=204)
def exchange_ticket(body: TicketRequest, response: Response, state: StateDep) -> None:
    """Обмен билета на cookie сеанса; билет одноразовый и живёт 60 секунд."""
    if not state.auth.register_attempt():
        raise ApiError(429, "auth.rate_limited", technical="ticket exchange rate exceeded")
    session = state.auth.consume_ticket(body.ticket)
    if session is None:
        raise ApiError(401, "auth.ticket_invalid", technical="ticket missing, used or expired")
    # Cookie без `Secure`: транспорт — только петлевой интерфейс (10.4.1).
    response.set_cookie(
        key=SESSION_COOKIE,
        value=session.token,
        httponly=True,
        samesite="strict",
        path="/",
    )


@router.get("/session", response_model=SessionInfo)
def session_info(session: SessionDep) -> SessionInfo:
    """Сведения о сеансе: время окончания с учётом продления при активности."""
    return SessionInfo(authenticated=True, expires_at=session.expires_at)


@router.post("/logout", status_code=204)
def logout(session: SessionDep, response: Response, state: StateDep) -> None:
    """Выход: сеанс отзывается, cookie стирается."""
    state.auth.revoke(session.token)
    response.delete_cookie(key=SESSION_COOKIE, path="/")
