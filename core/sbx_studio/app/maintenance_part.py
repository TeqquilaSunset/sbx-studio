"""Часть композиции «Обслуживание `sbx`» (T-3.6.5, T-3.6.8, T-3.6.6).

Собирает службу выхода, обновления и сброса (`diagnostics/maintenance`) и
подключает её маршруты (`api/maintenance`, роутер уже собран в контракте).
Корень композиции кладёт службу в `state.maintenance` — до этого маршруты
отвечают 503. Бизнес-логики здесь нет.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.maintenance import router as maintenance_router
from sbx_studio.diagnostics.daemon import DaemonService
from sbx_studio.diagnostics.health import HealthService
from sbx_studio.diagnostics.maintenance import MaintenanceService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.capabilities import Capabilities
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.text import Params
from sbx_studio.store.settings import SettingsStore

#: Публикация события в шину ядра: конверт собирает шина, возврат не нужен.
Publish = Callable[[str, Params], object]


@dataclass
class MaintenancePart:
    """Служба обслуживания и её маршруты для корня композиции."""

    service: MaintenanceService
    router: APIRouter


def build_maintenance_part(
    *,
    client: SbxApi | None,
    engine: OperationEngine,
    health: HealthService,
    settings: SettingsStore,
    daemon: DaemonService,
    capabilities: Capabilities | None = None,
    publish: Publish | None = None,
    login_reset: Callable[[], None] | None = None,
    demo: bool = False,
) -> MaintenancePart:
    """Собирает службу обслуживания; маршруты — общие `api/maintenance`."""
    service = MaintenanceService(
        client=client,
        engine=engine,
        health=health,
        settings=settings,
        daemon=daemon,
        capabilities=capabilities,
        publish=publish,
        login_reset=login_reset,
        demo=demo,
    )
    return MaintenancePart(service=service, router=maintenance_router)


__all__ = ["MaintenancePart", "build_maintenance_part"]
