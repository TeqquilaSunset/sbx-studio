"""Сборка части «Настройки `sbx`»: служба настроек и два роутера.

Корень композиции вызывает `build_sbx_settings_part` и присваивает службу
`state.sbx_settings`. Бизнес-логики здесь нет: таблица, операции изменения и
сброса, проба пути к реестру — в `diagnostics/sbx_settings.py`, маршруты — в
`api/sbx_settings.py` (они уже подключены к каркасу как заглушки и отвечают
503, пока служба не присвоена).
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.sbx_settings import registry_router, router
from sbx_studio.diagnostics.health import HealthService
from sbx_studio.diagnostics.sbx_settings import SbxSettingsService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.client import SbxApi


@dataclass
class SbxSettingsPart:
    """Часть «Настройки `sbx`»: служба для `state.sbx_settings` и роутеры."""

    service: SbxSettingsService
    routers: list[APIRouter]


def build_sbx_settings_part(
    *,
    client: SbxApi | None,
    engine: OperationEngine,
    health: HealthService,
    demo: bool,
) -> SbxSettingsPart:
    """Собирает службу настроек `sbx`; роутеры — из `api/sbx_settings.py`."""
    service = SbxSettingsService(client=client, engine=engine, health=health, demo=demo)
    return SbxSettingsPart(service=service, routers=[router, registry_router])


__all__ = ["SbxSettingsPart", "build_sbx_settings_part"]
