"""Сборка части «Мастер первого запуска»: служба и роутер.

Корень композиции получает готовыми службу «Доктора», библиотеку, клиента
``sbx`` и двигатель операций; здесь они связываются в ``OnboardingService``.
Бизнес-логики и маршрутов здесь нет: состояние и операции — в пакете
``onboarding``, маршруты — в ``api/onboarding.py``.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from fastapi import APIRouter

from sbx_studio.api.onboarding import build_onboarding_router
from sbx_studio.diagnostics.health import HealthService
from sbx_studio.library.service import LibraryService
from sbx_studio.onboarding.service import OnboardingService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.profiles.service import ProfileService
from sbx_studio.providers.service import ProviderService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.store.settings import SettingsStore


@dataclass
class OnboardingPart:
    """Часть «Мастер первого запуска»: служба и роутер для каркаса API."""

    service: OnboardingService
    router: APIRouter


def build_onboarding_part(
    *,
    settings: SettingsStore,
    health: HealthService,
    library: LibraryService,
    client: SbxApi | None,
    engine: OperationEngine,
    profiles: ProfileService | None = None,
    providers: ProviderService | None = None,
    data_dir: Path | None = None,
) -> OnboardingPart:
    """Собирает службу мастера и её роутер; зависимости переданы готовыми."""
    service = OnboardingService(
        settings=settings,
        health=health,
        library=library,
        client=client,
        engine=engine,
        profiles=profiles,
        providers=providers,
        data_dir=data_dir,
    )
    return OnboardingPart(service=service, router=build_onboarding_router(service))


__all__ = ["OnboardingPart", "build_onboarding_part"]
