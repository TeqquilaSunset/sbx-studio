"""Маршруты псевдотерминала: сеансы терминала песочницы (FR-SBX-08, SC-06, 10.60).

Тонкий слой без бизнес-логики: проверка песочницы, запуск псевдотерминала и
закрытие уходят в поток (``asyncio.to_thread``), вывод доставляет отдельное
соединение ``pty/stream.py``. Ошибки службы переводятся в ``ApiError``:
проверка тела — 400, нет песочницы или сеанса — 404, предел сеансов — 409,
иначе 503.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, Response, WebSocket

from sbx_studio.api.errors import ApiError, from_service
from sbx_studio.pty.service import (
    CONFLICT_CODES,
    NOT_FOUND_CODES,
    PtyControl,
    PtyOpenBody,
    PtySessionView,
)
from sbx_studio.pty.stream import PtyStream
from sbx_studio.shared.problems import CodeError


def _from_service(error: CodeError) -> ApiError:
    """Ошибка службы — ответ API: 404 нет песочницы или сеанса, 409 предел, иначе 503."""
    return from_service(error, not_found=NOT_FOUND_CODES, conflict=CONFLICT_CODES)


def build_pty_router(service: PtyControl, stream: PtyStream | None = None) -> APIRouter:
    """Роутер псевдотерминала; префикс версии добавляет корень композиции."""
    router = APIRouter(tags=["pty"])
    attach = stream if stream is not None else PtyStream(service)

    @router.post("/sandboxes/{name}/pty", status_code=201, response_model=PtySessionView)
    async def open_session(name: str, body: PtyOpenBody, response: Response) -> PtySessionView:
        """Открыть сеанс (201) или подключиться к существующему того же вида (200)."""
        try:
            view, created = await asyncio.to_thread(service.open, name, body)
        except CodeError as error:
            raise _from_service(error) from error
        response.status_code = 201 if created else 200
        return view

    @router.get("/sandboxes/{name}/pty", response_model=list[PtySessionView])
    async def list_sessions(name: str) -> list[PtySessionView]:
        """Сеансы песочницы — открытые и завершённые, не закрытые вручную."""
        try:
            return await asyncio.to_thread(service.list, name)
        except CodeError as error:
            raise _from_service(error) from error

    @router.get("/pty/sessions/{session_id}", response_model=PtySessionView)
    async def read_session(session_id: str) -> PtySessionView:
        """Состояние сеанса; нет — 404 `pty.session_not_found`."""
        try:
            return await asyncio.to_thread(service.get, session_id)
        except CodeError as error:
            raise _from_service(error) from error

    @router.delete("/pty/sessions/{session_id}", status_code=202, response_model=PtySessionView)
    async def close_session(session_id: str) -> PtySessionView:
        """Закрыть сеанс: Ctrl+C и закрытие без сирот; ответ — последнее состояние."""
        try:
            return await asyncio.to_thread(service.close, session_id)
        except CodeError as error:
            raise _from_service(error) from error

    @router.websocket("/pty/sessions/{session_id}")
    async def attach_session(websocket: WebSocket, session_id: str) -> None:
        """Соединение терминала: повтор буфера, живой вывод, ввод и размер."""
        await attach.handle(websocket, session_id)

    return router


__all__ = ["build_pty_router"]
