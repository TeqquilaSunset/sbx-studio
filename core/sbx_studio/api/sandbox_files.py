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

from fastapi import APIRouter, Query

from sbx_studio.api.errors import ApiError
from sbx_studio.api.sandboxes import _raise_not_found
from sbx_studio.sandboxes.files import (
    DEFAULT_LOG_LINES,
    MAX_LOG_LINES,
    AgentLog,
    SandboxDirListing,
)
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.shared.problems import CodeError, is_sandbox_not_found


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
        if is_sandbox_not_found(error.body, getattr(error, "raw", "")):
            _raise_not_found(error, name)
        raise _translate(error) from error


def build_sandbox_files_router(service: SandboxService) -> APIRouter:
    """Роутер просмотра папок и журнала агента; зависимости готовые."""
    router = APIRouter()

    @router.get("/sandboxes/{name}/files", response_model=SandboxDirListing)
    async def list_sandbox_files(name: str, path: str = "/") -> SandboxDirListing:
        """Содержимое папки песочницы; первая строка ``find`` описывает сам путь."""
        return await asyncio.to_thread(_call, name, lambda: service.list_dir(name, path))

    @router.get("/sandboxes/{name}/agent-log", response_model=AgentLog)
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
