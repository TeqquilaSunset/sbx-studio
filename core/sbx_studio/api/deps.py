"""Зависимости обработчиков: состояние службы, сеанс, пропуск запуска.

Тип состояния живёт в корне композиции (app), api корень не импортирует — поэтому
здесь он `Any`, а проверка типов происходит на стороне корня композиции.
"""

from __future__ import annotations

from typing import Annotated, Any, cast

from fastapi import Depends, Request

from sbx_studio.api.errors import unauthorized
from sbx_studio.api.security import BOOTSTRAP_HEADER, SESSION_SCOPE_KEY, SessionLike


def get_state(request: Request) -> Any:
    """Состояние службы, положенное корнем композиции в `app.state`."""
    return request.app.state.sbx_studio


def get_session(request: Request) -> SessionLike:
    """Сеанс, проверенный промежуточным обработчиком; отсутствие — отказ."""
    session = request.scope.get("state", {}).get(SESSION_SCOPE_KEY)
    if session is None:
        raise unauthorized("auth.required")
    return cast(SessionLike, session)


def require_bootstrap(request: Request, state: Annotated[Any, Depends(get_state)]) -> None:
    """Проверка пропуска запуска (заголовок `X-Sbx-Studio-Bootstrap`).

    Точки, требующие пропуск: выдача билета и остановка ядра (раздел 10.3.3).
    """
    provided = request.headers.get(BOOTSTRAP_HEADER)
    if not state.auth.bootstrap_matches(provided):
        raise unauthorized("auth.bootstrap_invalid", technical="bootstrap token mismatch")


# Псевдонимы зависимостей для обработчиков маршрутов.
StateDep = Annotated[Any, Depends(get_state)]
SessionDep = Annotated[SessionLike, Depends(get_session)]
BootstrapDep = Annotated[None, Depends(require_bootstrap)]
