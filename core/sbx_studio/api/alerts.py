"""Маршрут оповещений обзора (FR-DASH-04, T-3.6.13, SC-01).

Тонкий слой без бизнес-логики: ``GET /alerts`` отдаёт ``AlertsView`` службы
оповещений, чтение уходит в поток (``asyncio.to_thread``). Роутер без
префикса; версию ``/api/v1`` добавляет корень композиции. Сбои источников
служба переводит в ``unchecked``, поэтому маршрут отвечает 200.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter

from sbx_studio.alerts.service import AlertsService, AlertsView


def build_alerts_router(service: AlertsService) -> APIRouter:
    """Роутер оповещений обзора; версию префиксом добавляет корень композиции."""
    router = APIRouter()

    @router.get("/alerts", response_model=AlertsView)
    async def read_alerts() -> AlertsView:
        return await asyncio.to_thread(service.alerts)

    return router


__all__ = ["build_alerts_router"]
