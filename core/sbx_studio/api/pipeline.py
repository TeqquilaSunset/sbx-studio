"""Маршруты конвейера сборки: подача сборки, отчёт и предпроверка (T-2.3.2/3/5).

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции. Логики
здесь нет: служба конвейера подаёт операцию, читает отчёт и собирает
предпроверку. Нет отчёта — 404 ``pipeline.report_not_found``; без клиента
``sbx`` сборка отвечает 503 ``system.no_sbx``, как маршруты песочниц.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter

from sbx_studio.api.errors import ApiError, not_found
from sbx_studio.ops.models import Operation
from sbx_studio.pipeline.models import BuildReport, PreflightReport
from sbx_studio.pipeline.service import PipelineService
from sbx_studio.shared.problems import CodeError


def build_pipeline_router(service: PipelineService) -> APIRouter:
    """Роутер конвейера; зависимости переданы готовыми — логики в api нет."""
    router = APIRouter()

    @router.post("/images/{image_id}/build", status_code=202, response_model=Operation)
    async def build_image(image_id: str) -> Operation:
        """Подать операцию `image.build` (конвейер сборки образа)."""
        try:
            return await service.submit_build(image_id)
        except CodeError as error:
            if error.body.code == "system.no_sbx":
                raise ApiError(
                    503,
                    "system.no_sbx",
                    technical=error.body.technical or "sbx client is unavailable",
                ) from error
            if error.body.code == "render.image_not_found":
                raise not_found(
                    error.body.code,
                    params=dict(error.body.params),
                    technical=error.body.technical,
                ) from error
            raise

    @router.get("/images/{image_id}/report", response_model=BuildReport)
    async def read_report(image_id: str) -> BuildReport:
        """Отчёт о последней сборке образа; файла нет — 404 pipeline.report_not_found."""
        report = await asyncio.to_thread(service.report, image_id)
        if report is None:
            raise not_found("pipeline.report_not_found", params={"id": image_id})
        return report

    @router.post("/images/{image_id}/preflight", response_model=PreflightReport)
    async def preflight_image(image_id: str) -> PreflightReport:
        """Предпроверка перед сборкой: ассеты, кэш, файлы кита и проверка образа."""
        try:
            return await asyncio.to_thread(service.preflight, image_id)
        except CodeError as error:
            if error.body.code == "render.image_not_found":
                raise not_found(
                    error.body.code,
                    params=dict(error.body.params),
                    technical=error.body.technical,
                ) from error
            raise

    return router


__all__ = ["build_pipeline_router"]
