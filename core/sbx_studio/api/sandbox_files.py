"""Маршруты файлов песочницы и журнала агента (T-2.5.6, FR-SBX-06).

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции. Только
просмотр: список папки и хвост журнала сервера агента OpenCode — короткие
команды ``sbx exec``, поэтому маршрут уводит вызов в поток. Логики в ``api``
нет: вызов службы и перевод ошибок (``CodeError`` → ``ApiError``, отсутствие
песочницы — 404 ``sandbox.not_found``, без клиента ``sbx`` — 503 ``system.no_sbx``).
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable

from fastapi import APIRouter, Depends, Query, Request

from sbx_studio.api.errors import ApiError
from sbx_studio.api.sandboxes import _is_sandbox_not_found, _raise_not_found
from sbx_studio.sandboxes.files import (
    DEFAULT_LOG_LINES,
    MAX_LOG_LINES,
    AgentLog,
    SandboxDirListing,
)
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.shared.problems import CodeError, Issue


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


def _call[T](name: str, action: Callable[[], T]) -> T:
    try:
        return action()
    except CodeError as error:
        if _is_sandbox_not_found(error):
            _raise_not_found(error, name)
        raise _translate(error) from error


def _check_limit(request: Request) -> None:
    """``limit`` вне диапазона — 422 (те же границы, что у ``Query``)."""
    raw = request.query_params.get("limit")
    if raw is None:
        return
    try:
        value = int(raw)
    except ValueError:
        return
    if 1 <= value <= MAX_LOG_LINES:
        return
    reason = "greater_than_equal" if value < 1 else "less_than_equal"
    raise ApiError(
        422,
        "request.invalid",
        technical="request validation failed",
        details=[
            Issue(
                key="limit",
                code="request.invalid_field",
                params={
                    "reason": reason,
                    "message": f"limit must be between 1 and {MAX_LOG_LINES}",
                },
            )
        ],
    )


def build_sandbox_files_router(service: SandboxService) -> APIRouter:
    """Роутер просмотра папок и журнала агента; зависимости готовые."""
    router = APIRouter()

    @router.get("/sandboxes/{name}/files", response_model=SandboxDirListing)
    async def list_sandbox_files(name: str, path: str = "/") -> SandboxDirListing:
        """Содержимое папки песочницы; первая строка ``find`` описывает сам путь."""
        return await asyncio.to_thread(_call, name, lambda: service.list_dir(name, path))

    @router.get(
        "/sandboxes/{name}/agent-log",
        response_model=AgentLog,
        dependencies=[Depends(_check_limit)],
    )
    async def read_agent_log(
        name: str,
        limit: int = Query(DEFAULT_LOG_LINES, ge=1, le=MAX_LOG_LINES),
    ) -> AgentLog:
        """Хвост журнала сервера агента; пока файла нет — ``exists: false``."""
        return await asyncio.to_thread(_call, name, lambda: service.agent_log(name, limit))

    return router


__all__ = [
    "AgentLog",
    "SandboxDirListing",
    "build_sandbox_files_router",
]
