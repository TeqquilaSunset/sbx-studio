"""Маршруты входа в Docker (FR-ONB-04, 4.8): старт, состояние, ввод, размер, отмена.

Собирается корнем композиции: `build_login_router(service)`; подключается с
префиксом версии (`/api/v1`), сам роутер без префикса. Логики в api нет:
служба входа живёт в пакете diagnostics. Конечных точек произвольного
выполнения команд нет: псевдотерминал открывается только для входа в Docker,
ввод — только в сессию входа.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.errors import not_found
from sbx_studio.diagnostics.login import LoginService, LoginSessionInfo
from sbx_studio.shared.models import CamelModel

#: Предел ввода: строка терминала, а не поток данных.
MAX_INPUT_LENGTH = 2048


class LoginInputBody(CamelModel):
    """Ввод терминала: строка или `\\u0003` — прерывание (Ctrl+C)."""

    text: str = Field(min_length=1, max_length=MAX_INPUT_LENGTH)


class LoginResizeBody(CamelModel):
    """Размер терминала в символах; пределы — разумный экран, не окно браузера."""

    cols: int = Field(ge=2, le=500)
    rows: int = Field(ge=2, le=300)


def build_login_router(service: LoginService) -> APIRouter:
    """Маршруты сессии входа; зависимости переданы готовыми — логики в api нет."""
    router = APIRouter()

    @router.post("/system/login", status_code=202, response_model=LoginSessionInfo)
    async def start_login() -> LoginSessionInfo:
        """Начать вход: `sbx login` в псевдотерминале (FR-ONB-04)."""
        return await asyncio.to_thread(service.start)

    @router.get("/system/login", response_model=LoginSessionInfo | None)
    async def get_login_session() -> LoginSessionInfo | None:
        """Последняя или активная сессия; входа не было — `null` (после перезагрузки)."""
        return service.current()

    @router.get("/system/login/{session_id}", response_model=LoginSessionInfo)
    async def get_login_session_by_id(session_id: str) -> LoginSessionInfo:
        """Сессия по идентификатору; неизвестная — 404."""
        info = service.get(session_id)
        if info is None:
            raise not_found("login.not_found", params={"id": session_id})
        return info

    @router.post("/system/login/{session_id}/input", status_code=202)
    async def post_login_input(session_id: str, body: LoginInputBody) -> dict[str, str]:
        """Отправить ввод в терминал сессии (в том числе `\\u0003` — Ctrl+C)."""
        if service.get(session_id) is None:
            raise not_found("login.not_found", params={"id": session_id})
        await asyncio.to_thread(service.send_input, session_id, body.text)
        return {}

    @router.post("/system/login/{session_id}/resize", status_code=202)
    async def post_login_resize(session_id: str, body: LoginResizeBody) -> dict[str, str]:
        """Изменить размер терминала сессии."""
        if service.get(session_id) is None:
            raise not_found("login.not_found", params={"id": session_id})
        await asyncio.to_thread(service.resize, session_id, cols=body.cols, rows=body.rows)
        return {}

    @router.post(
        "/system/login/{session_id}/cancel",
        status_code=202,
        response_model=LoginSessionInfo,
    )
    async def post_login_cancel(session_id: str) -> LoginSessionInfo:
        """Отменить вход: Ctrl+C, затем закрытие сессии; статус `cancelled`."""
        if service.get(session_id) is None:
            raise not_found("login.not_found", params={"id": session_id})
        return await asyncio.to_thread(service.cancel, session_id)

    return router
