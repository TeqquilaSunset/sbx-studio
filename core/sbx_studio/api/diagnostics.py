"""Маршруты «Доктора»: состояние окружения, обновление, отчёт diagnose, журнал.

Бизнес-логики нет: служба здоровья валидирует запрос и считает отчёт
(``diagnostics/health.py``). Отчёт ``sbx diagnose`` без клиента недоступен —
503 с кодом; хвост журнала — то же.
"""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Query

from sbx_studio.api.errors import ApiError
from sbx_studio.diagnostics.daemon_logs import DaemonLogTail
from sbx_studio.diagnostics.health import DiagnoseReportOut, EnvironmentHealth, HealthService
from sbx_studio.shared.problems import CodeError


def build_diagnostics_router(service: HealthService) -> APIRouter:
    """Роутер «Доктора»; версию префиксом добавляет корень композиции."""
    router = APIRouter()

    @router.get("/system/health", response_model=EnvironmentHealth)
    async def read_health() -> EnvironmentHealth:
        return await service.health()

    @router.post("/system/health/refresh", response_model=EnvironmentHealth)
    async def refresh_health() -> EnvironmentHealth:
        """Полная проверка, включая сетевые пробы; результат идёт в кеш."""
        return await service.refresh()

    @router.get("/system/diagnose", response_model=DiagnoseReportOut)
    async def read_diagnose() -> DiagnoseReportOut:
        try:
            return await asyncio.to_thread(service.diagnose)
        except CodeError as error:
            raise ApiError(
                503,
                "diagnose.unavailable",
                technical=error.body.technical or error.body.code,
            ) from error

    @router.get("/system/daemon-logs", response_model=DaemonLogTail)
    async def read_daemon_logs(
        max_lines: Annotated[int | None, Query(alias="maxLines")] = None,
    ) -> DaemonLogTail:
        try:
            return await asyncio.to_thread(service.daemon_log_tail, max_lines)
        except CodeError as error:
            raise ApiError(
                503,
                "daemon_logs.unavailable",
                technical=error.body.technical or error.body.code,
            ) from error

    return router


__all__ = ["build_diagnostics_router"]
