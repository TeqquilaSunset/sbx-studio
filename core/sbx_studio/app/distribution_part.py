"""Часть композиции «Шаблоны и тары» (T-2.3.6..10, T-3.5.1..3): служба и роутер.

Собирает `DistributionService` и его маршруты; зависимости (двигатель операций,
клиент sbx, служба библиотеки, каталог кита шлюза рендера) переданы готовыми.
В демо-режиме клиент — `FakeSbx` на записанных ответах; без клиента маршруты,
которым нужен `sbx`, отвечают 503, а список таров, копирование, публикация,
статус `gh` и zip кита работают без него.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from fastapi import APIRouter

from sbx_studio.api.distribution import build_dist_router
from sbx_studio.app.demo import demo_sbx_api
from sbx_studio.app.state import AppState
from sbx_studio.distribution.service import DistributionService, KitPublisher
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.problems import CodeError


@dataclass
class DistributionPart:
    """Служба шаблонов и таров и её маршруты для корня композиции."""

    service: DistributionService
    router: APIRouter


def build_distribution_part(
    state: AppState,
    *,
    engine: OperationEngine,
    client: SbxApi | None,
    library: LibraryService,
    kit_dir: Callable[[str], Path] | None = None,
    publish_kit: KitPublisher | None = None,
) -> DistributionPart:
    """Собирает службу шаблонов и таров и роутер; в демо настоящий CLI не запускается."""
    if state.demo and client is None:
        try:
            client = demo_sbx_api()
        except CodeError:
            client = None
    service = DistributionService(
        engine=engine,
        client=client,
        library=library,
        scrubber=state.scrubber,
        kit_dir=kit_dir,
        publish_kit=publish_kit,
    )
    return DistributionPart(service=service, router=build_dist_router(service))


__all__ = ["DistributionPart", "build_distribution_part"]
