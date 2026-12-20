"""Сборка части «Сеть»: службы и роутеры пакета 2.6 и пакета 3.2.

Корень композиции вызывает ``build_network_part`` и подключает роутер с
префиксом версии. Без клиента ``sbx`` роутер отвечает 503 ``system.no_sbx``.
Пакет 3.2 (T-3.2.1…T-3.2.5) добавляет службы входящих разрешений, проверки
«что если» с подробностями правил и профилями, смены режима и применения.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.network_approvals import build_network_approvals_router
from sbx_studio.api.network_inspect import build_network_inspect_router
from sbx_studio.api.network_policy import build_network_policy_router
from sbx_studio.api.network_rules import build_network_rules_router
from sbx_studio.diagnostics.health import HealthService
from sbx_studio.library.service import LibraryService
from sbx_studio.network.approvals import ApprovalsService
from sbx_studio.network.inspect import NetworkInspectService
from sbx_studio.network.operations import PolicyRuleService
from sbx_studio.network.policy_mode import GlobalPolicyService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.client import SbxApi
from sbx_studio.store.settings import SettingsStore


@dataclass
class NetworkPart:
    """Часть «Сеть»: службы и общий роутер для каркаса API."""

    service: PolicyRuleService
    approvals: ApprovalsService
    inspect: NetworkInspectService
    policy: GlobalPolicyService
    router: APIRouter


def build_network_part(
    *,
    client: SbxApi | None,
    engine: OperationEngine,
    library: LibraryService,
    settings: SettingsStore,
    health: HealthService | None,
) -> NetworkPart:
    """Собирает службы и роутер сети поверх адаптера ``sbx``."""
    service = PolicyRuleService(client=client, engine=engine)
    approvals = ApprovalsService(client=client, engine=engine)
    inspect = NetworkInspectService(client=client)
    policy = GlobalPolicyService(
        client=client,
        engine=engine,
        # Сброс политики перезапускает демона: кеш «Доктора» сбрасывается
        # после операции (T-3.2.4); без службы здоровья сбрасывать нечего.
        invalidate_health=health.invalidate if health is not None else None,
    )
    router = APIRouter()
    router.include_router(
        build_network_rules_router(
            client=client,
            service=service,
            library=library,
            settings=settings,
            health=health,
        )
    )
    router.include_router(build_network_approvals_router(approvals))
    router.include_router(build_network_inspect_router(inspect))
    router.include_router(build_network_policy_router(policy))
    return NetworkPart(
        service=service,
        approvals=approvals,
        inspect=inspect,
        policy=policy,
        router=router,
    )


__all__ = ["NetworkPart", "build_network_part"]
