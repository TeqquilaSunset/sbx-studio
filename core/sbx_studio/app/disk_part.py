"""Сборка части «Место, скорость, журнал, архив» (пакет 3.6; T-3.6.2…T-3.6.4, T-3.6.7).

Корень композиции вызывает ``build_disk_part`` и присваивает слоты состояния
(``disk_care``, ``log_level_control``, ``archive_service``) и роутер. Бизнес-
логики здесь нет: службы — в пакете ``diagnostics``, маршруты — в ``api``.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from fastapi import APIRouter

from sbx_studio.api.archive import router as archive_router
from sbx_studio.api.disk import router as disk_router
from sbx_studio.api.log_level import router as log_level_router
from sbx_studio.diagnostics.archive import ArchiveService
from sbx_studio.diagnostics.disk import DiskService
from sbx_studio.diagnostics.health import HealthService
from sbx_studio.diagnostics.log_level import LogLevelService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Params


@dataclass
class DiskPart:
    """Часть «Место, скорость, журнал, архив»: службы и общий роутер."""

    care: DiskService
    log_level: LogLevelService
    archive: ArchiveService
    router: APIRouter


def build_disk_part(
    *,
    client: SbxApi | None,
    engine: OperationEngine,
    health: HealthService,
    data_dir: Path,
    app_version: str,
    scrubber: SecretScrubber,
    demo: bool,
    publish: Callable[[str, Params], object] | None = None,
) -> DiskPart:
    """Собирает службы места, скорости, уровня журнала и архива с их роутерами.

    Службы делят двигатель операций и кеш «Доктора»: после операций кеш
    сбрасывается (10.49, T-3.6.1). ``publish`` — публикация событий шины
    (после очистки — ``sandboxes.changed``).
    """
    care = DiskService(
        client=client,
        engine=engine,
        health=health,
        data_dir=data_dir,
        publish=publish,
        demo=demo,
    )
    control = LogLevelService(client=client, engine=engine, health=health, demo=demo)
    archive = ArchiveService(
        client=client,
        engine=engine,
        health=health,
        data_dir=data_dir,
        app_version=app_version,
        scrubber=scrubber,
        demo=demo,
    )
    router = APIRouter()
    router.include_router(disk_router)
    router.include_router(log_level_router)
    router.include_router(archive_router)
    return DiskPart(care=care, log_level=control, archive=archive, router=router)


__all__ = ["DiskPart", "build_disk_part"]
