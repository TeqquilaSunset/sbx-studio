"""Сборка части «Сеть»: служба операций правил и роутер пакета 2.6.

Корень композиции вызывает ``build_network_part`` и подключает роутер с
префиксом версии. Без клиента ``sbx`` роутер отвечает 503 ``system.no_sbx``.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.network_rules import build_network_rules_router
from sbx_studio.diagnostics.health import HealthService
from sbx_studio.library.service import LibraryService
from sbx_studio.network.operations import PolicyRuleService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.client import SbxApi
from sbx_studio.store.settings import SettingsStore


@dataclass
class NetworkPart:
    """Часть «Сеть»: служба правил и роутер для каркаса API."""

    service: PolicyRuleService
    router: APIRouter


def build_network_part(
    *,
    client: SbxApi | None,
    engine: OperationEngine,
    library: LibraryService,
    settings: SettingsStore,
    health: HealthService | None,
) -> NetworkPart:
    """Собирает службу правил и роутер сети поверх адаптера ``sbx``."""
    service = PolicyRuleService(client=client, engine=engine)
    router = build_network_rules_router(
        client=client,
        service=service,
        library=library,
        settings=settings,
        health=health,
    )
    return NetworkPart(service=service, router=router)


__all__ = ["NetworkPart", "build_network_part"]
