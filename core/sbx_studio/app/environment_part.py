"""Сборка части «Переменные окружения»: служба песочницы и роутер (FR-ENV-03/05).

Эффективные переменные образа не требуют клиента ``sbx`` — часть работает и
в ограниченном режиме; фактические переменные песочницы используют общий клиент.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.environment import build_environment_router
from sbx_studio.environment.service import EnvironmentService
from sbx_studio.library.service import LibraryService
from sbx_studio.sbx.client import SbxApi


@dataclass
class EnvironmentPart:
    """Служба переменных песочницы и её маршруты."""

    service: EnvironmentService
    router: APIRouter


def build_environment_part(client: SbxApi | None, *, library: LibraryService) -> EnvironmentPart:
    """Собирает службу переменных и роутер поверх библиотеки и адаптера."""
    service = EnvironmentService(client)
    return EnvironmentPart(
        service=service,
        router=build_environment_router(service, library),
    )


__all__ = ["EnvironmentPart", "build_environment_part"]
