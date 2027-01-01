"""Сборка части «Профиль компании»: служба чтения/применения и роутер (T-3.14.16).

Корень композиции вызывает ``build_company_part`` и подключает роутер с
префиксом версии. Служба ходит в docker-хранилище тем же путём, что и
хранилища образов (ключ реестра из хранилища учётных данных ОС, CA из
`certs/` библиотеки, фильтр сокрытия), читает и меняет настройки приложения
через `SettingsStore`, а настройки `sbx` — через клиент `sbx` внутри операции
`company.apply`.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.company import build_company_router
from sbx_studio.company.service import CompanyClientFactory, CompanyProfileService
from sbx_studio.diagnostics.health import HealthService
from sbx_studio.diagnostics.sbx_settings import SbxSettingsService
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.platform.credentials import CredentialStore
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore


@dataclass
class CompanyPart:
    """Часть «Профиль компании»: служба и роутер для каркаса API."""

    service: CompanyProfileService
    router: APIRouter


def build_company_part(
    *,
    library: LibraryService,
    settings: SettingsStore,
    engine: OperationEngine,
    client: SbxApi | None,
    sbx_settings: SbxSettingsService,
    health: HealthService,
    credentials: CredentialStore | None,
    scrubber: SecretScrubber,
    demo: bool,
    client_factory: CompanyClientFactory | None = None,
) -> CompanyPart:
    """Собирает службу профиля компании и роутер."""
    service = CompanyProfileService(
        library,
        settings,
        client=client,
        sbx_settings=sbx_settings,
        engine=engine,
        health=health,
        credentials=credentials,
        scrubber=scrubber,
        client_factory=client_factory,
        demo=demo,
    )
    return CompanyPart(service=service, router=build_company_router(service))


__all__ = ["CompanyPart", "build_company_part"]
