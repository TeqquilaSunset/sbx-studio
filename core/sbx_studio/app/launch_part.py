"""Часть композиции «Запуск профиля» (T-2.4.5..7, 9, 11): служба и роутер.

Собирает ``LaunchService`` и его маршрут поверх готовых службы профилей,
двигателя операций, клиента ``sbx`` и библиотеки образов. Открытие клиента —
платформенная функция ``open_url``; в тестах подставляется заглушка.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

import httpx
from fastapi import APIRouter

from sbx_studio.api.launch import build_launch_router
from sbx_studio.app.state import AppState
from sbx_studio.launch.service import LaunchService
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.platform.opener import open_url
from sbx_studio.profiles.service import ProfileService
from sbx_studio.registry.passport import StorePassportService
from sbx_studio.registry.resolution import RegistryReleaseResolver
from sbx_studio.sbx.client import SbxApi
from sbx_studio.store.settings import SettingsStore


@dataclass
class LaunchPart:
    """Служба запуска профиля и её маршруты для корня композиции."""

    service: LaunchService
    router: APIRouter


def build_launch_part(
    state: AppState,
    *,
    profiles: ProfileService,
    engine: OperationEngine,
    client: SbxApi | None,
    library: LibraryService,
    opener: Callable[[str], object] = open_url,
    transport: httpx.AsyncBaseTransport | None = None,
    registry_releases: RegistryReleaseResolver | None = None,
    passports: StorePassportService | None = None,
    settings: SettingsStore | None = None,
) -> LaunchPart:
    """Собирает службу запуска и роутер; зависимости пришли из композиции."""
    del state  # состояние нужно корню композиции; службе запуска оно не требуется
    service = LaunchService(
        profiles=profiles,
        client=client,
        engine=engine,
        library=library,
        opener=opener,
        transport=transport,
        registry_releases=registry_releases,
        passports=passports,
        settings=settings,
    )
    return LaunchPart(service=service, router=build_launch_router(service))


__all__ = ["LaunchPart", "build_launch_part"]
