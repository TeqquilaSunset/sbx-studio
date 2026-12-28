"""Маршрут внешнего терминала песочницы (T-2.5.8, FR-SBX-08, FR-CLI-05).

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции. Открытие
окна — платформенный вызов на секунды, поэтому уходит в поток; логики в ``api``
нет: маршрут вызывает ``sandboxes.terminal.open_terminal_for``. Без клиента
``sbx`` — 503 ``system.no_sbx``; песочницы нет — 404 ``sandbox.not_found``;
окно открыть не удалось — 503 ``terminal.failed`` с подсказкой показать
команду подключения; демо-режим — 409 ``system.demo``.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.errors import ApiError
from sbx_studio.api.sandboxes import _raise_not_found
from sbx_studio.platform.terminal import TerminalError, TerminalKind
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.sandboxes.terminal import TerminalSession, open_terminal_for
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, is_sandbox_not_found


class SandboxTerminalRequest(CamelModel):
    """Тело POST /sandboxes/{name}/terminal: какой сеанс открыть."""

    session: TerminalSession = Field(default_factory=lambda: "agent")


class TerminalOpened(CamelModel):
    """Итог: песочница, сеанс, вид окна и команда для показа и копирования."""

    sandbox: str
    session: TerminalSession
    kind: TerminalKind
    command: str


def _translate(error: CodeError) -> ApiError:
    """Ошибка службы/CLI → тело ошибки API; отсутствие клиента — 503."""
    if error.body.code == "system.no_sbx":
        return ApiError(
            503,
            "system.no_sbx",
            technical=error.body.technical or "sbx client is unavailable",
        )
    return ApiError(
        409,
        error.body.code,
        params=dict(error.body.params),
        technical=error.body.technical,
        details=list(error.body.details),
        hints=list(error.body.hints),
        output=error.body.output,
    )


def _open(service: SandboxService, name: str, session: TerminalSession) -> TerminalOpened:
    try:
        client = service.require_client()
        result = open_terminal_for(client, name, session)
    except CodeError as error:
        if is_sandbox_not_found(error.body, getattr(error, "raw", "")):
            _raise_not_found(error, name)
        raise _translate(error) from error
    except TerminalError as error:
        raise ApiError(
            503,
            "terminal.failed",
            params={"name": name, "session": session},
            technical=error.technical,
            hints=["terminal.hint.command"],
        ) from error
    return TerminalOpened(
        sandbox=result.sandbox,
        session=result.session,
        kind=result.kind,
        command=result.command,
    )


def build_sandbox_terminal_router(service: SandboxService) -> APIRouter:
    """Роутер внешнего терминала песочницы; версию префиксом добавляет корень."""
    router = APIRouter()

    @router.post("/sandboxes/{name}/terminal", response_model=TerminalOpened)
    async def open_sandbox_terminal(name: str, request: SandboxTerminalRequest) -> TerminalOpened:
        """Открыть внешнее окно терминала с сеансом песочницы."""
        return await asyncio.to_thread(_open, service, name, request.session)

    return router


__all__ = [
    "SandboxTerminalRequest",
    "TerminalOpened",
    "build_sandbox_terminal_router",
]
