"""Часть композиции «Шаблоны и тары» (T-2.3.6..10): служба и роутер.

Собирает `DistService` и его маршруты; зависимости (двигатель операций,
клиент sbx, служба библиотеки) переданы готовыми. В демо-режиме клиент —
`FakeSbx` на записанных ответах; без клиента маршруты, которым нужен `sbx`,
отвечают 503, а список таров читается из библиотеки.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.dist import build_dist_router
from sbx_studio.app.demo import demo_sbx_api
from sbx_studio.app.state import AppState
from sbx_studio.dist.service import DistService
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.problems import CodeError


@dataclass
class DistPart:
    """Служба шаблонов и таров и её маршруты для корня композиции."""

    service: DistService
    router: APIRouter


def build_dist_part(
    state: AppState,
    *,
    engine: OperationEngine,
    client: SbxApi | None,
    library: LibraryService,
) -> DistPart:
    """Собирает службу шаблонов и таров и роутер; в демо настоящий CLI не запускается."""
    if state.demo and client is None:
        try:
            client = demo_sbx_api()
        except CodeError:
            client = None
    service = DistService(
        engine=engine,
        client=client,
        library=library,
        scrubber=state.scrubber,
    )
    return DistPart(service=service, router=build_dist_router(service))


__all__ = ["DistPart", "build_dist_part"]
