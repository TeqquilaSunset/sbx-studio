"""Сборка части «Провайдеры»: служба и роутер (FR-PRV-01/04)."""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.providers import build_providers_router
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.providers.service import ProviderService
from sbx_studio.sbx.client import SbxApi


@dataclass
class ProvidersPart:
    """Часть «Провайдеры»: служба и роутер для корня композиции."""

    service: ProviderService
    router: APIRouter


def build_providers_part(
    *,
    engine: OperationEngine,
    client: SbxApi | None,
    library: LibraryService,
    demo: bool = False,
) -> ProvidersPart:
    """Собирает службу провайдеров и роутер; ``demo`` — демо-режим ядра."""
    service = ProviderService(engine=engine, library=library, client=client, demo=demo)
    return ProvidersPart(service=service, router=build_providers_router(service))


__all__ = ["ProvidersPart", "build_providers_part"]
