"""Сборка части «Оповещения обзора»: служба и роутер (T-3.6.13, FR-DASH-04).

Профили читаются из хранилища, сертификаты — из каталога ``certs/`` текущей
библиотеки, признак идущей сборки — по активным операциям ``image.build``
и ``image.check`` (обе создают сборочные песочницы приложения). Остальные
источники (расхождение состава образов, провайдеры, клиент ``sbx``) приходят
от корня композиции готовыми вызываемыми объектами.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from fastapi import APIRouter

from sbx_studio.alerts.service import AlertsService
from sbx_studio.api.alerts import build_alerts_router
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import ACTIVE_STATUSES
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.providers.models import ProviderView
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.problems import CodeError


@dataclass
class AlertsPart:
    """Оповещения обзора: служба и её роутер для корня композиции."""

    service: AlertsService
    router: APIRouter


#: Типы активных операций, создающих сборочные песочницы приложения.
SANDBOX_OPERATION_TYPES = frozenset({"image.build", "image.check"})


def build_alerts_part(
    *,
    data_dir: Path,
    library: LibraryService,
    client: SbxApi | None,
    divergence: Callable[[str], tuple[bool, list[str]]],
    provider_views: Callable[[], list[ProviderView]],
    engine: OperationEngine,
    busy: Callable[[], bool] | None = None,
) -> AlertsPart:
    """Собирает службу оповещений: профили — из хранилища, сертификаты — из библиотеки,
    «идёт ли сборка» — по активным операциям ``image.build``/``image.check``.

    ``busy`` позволяет корню композиции передать общую проверку активных
    операций; без неё признак считается здесь по движку.
    """
    profiles = ProfileStore(data_dir)

    def certificates_dir() -> Path | None:
        try:
            return library.current().root / "certs"
        except CodeError:
            return None

    def building() -> bool:
        if busy is not None:
            return busy()
        for status in ACTIVE_STATUSES:
            for operation in engine.list(limit=100, status=status):
                if operation.type in SANDBOX_OPERATION_TYPES:
                    return True
        return False

    service = AlertsService(
        library=library,
        client=client,
        profiles=profiles.list,
        divergence=divergence,
        provider_views=provider_views,
        certificates_dir=certificates_dir,
        building=building,
    )
    return AlertsPart(service=service, router=build_alerts_router(service))


__all__ = ["SANDBOX_OPERATION_TYPES", "AlertsPart", "build_alerts_part"]
