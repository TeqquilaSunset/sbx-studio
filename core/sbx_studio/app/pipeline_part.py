"""Часть композиции «Конвейер сборки образа» (T-2.3.2/3/5): служба и роутер.

Собирает `PipelineService` и его маршруты; зависимости (двигатель операций,
шлюз рендера, клиент sbx) переданы готовыми. Собственный сборщик buildx
создаётся здесь со своим бегунком процессов и сокрытием секретов; в
демо-режиме сборщика нет (``builder=None``), клиент — ``FakeSbx``, настоящие
``sbx`` и ``docker`` не запускаются вовсе (10.12).
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.builds import build_builds_router
from sbx_studio.api.pipeline import build_pipeline_router
from sbx_studio.app.demo import demo_sbx_api
from sbx_studio.app.state import AppState
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.pipeline.history import BuildHistoryService
from sbx_studio.pipeline.ports import BuilderPort, RenderPort
from sbx_studio.pipeline.service import PipelineService
from sbx_studio.platform.builder import BuilderManager
from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.problems import CodeError


@dataclass
class PipelinePart:
    """Служба конвейера, история сборок и их маршруты для корня композиции."""

    service: PipelineService
    history: BuildHistoryService
    router: APIRouter


def build_pipeline_part(
    state: AppState,
    *,
    engine: OperationEngine,
    render: RenderPort,
    client: SbxApi | None,
) -> PipelinePart:
    """Собирает службу конвейера и роутер; в демо настоящий CLI не запускается."""
    builder: BuilderPort | None
    if state.demo:
        builder = None
        if client is None:
            try:
                client = demo_sbx_api()
            except CodeError:
                client = None
    else:
        builder = BuilderManager(runner=ProcessRunner(scrubber=state.scrubber))
    service = PipelineService(
        engine=engine,
        render=render,
        client=client,
        builder=builder,
        scrubber=state.scrubber,
        demo=state.demo,
    )
    history = BuildHistoryService(
        builder=builder if isinstance(builder, BuilderManager) else None,
        scrubber=state.scrubber,
        demo=state.demo,
    )
    router = APIRouter()
    router.include_router(build_pipeline_router(service))
    router.include_router(build_builds_router(history))
    return PipelinePart(service=service, history=history, router=router)


__all__ = ["PipelinePart", "build_pipeline_part"]
