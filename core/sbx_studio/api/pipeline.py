"""Маршруты конвейера сборки: подача сборки, отчёт и предпроверка (T-2.3.2/3/5).

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции. Логики
здесь нет: служба конвейера подаёт операцию, читает отчёт и собирает
предпроверку. Нет отчёта — 404 ``pipeline.report_not_found``; без клиента
``sbx`` сборка отвечает 503 ``system.no_sbx``, как маршруты песочниц.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.errors import ApiError, not_found
from sbx_studio.api.library import translate_error
from sbx_studio.ops.models import Operation
from sbx_studio.pipeline.models import BuildReport, PreflightReport
from sbx_studio.pipeline.service import PipelineService
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError


class BuildRequest(CamelModel):
    """Необязательное тело POST /images/{id}/build: шаблон и подмены версий на сборку."""

    template: bool = True
    tool_overrides: dict[str, str] = Field(default_factory=dict)


def _translate(error: CodeError) -> ApiError:
    """Ошибка конвейера → ошибка API: нет клиента — 503, прочие — по таблице кодов."""
    if error.body.code == "system.no_sbx":
        return ApiError(
            503,
            "system.no_sbx",
            technical=error.body.technical or "sbx client is unavailable",
        )
    return translate_error(error)


def build_pipeline_router(service: PipelineService) -> APIRouter:
    """Роутер конвейера; зависимости переданы готовыми — логики в api нет."""
    router = APIRouter()

    @router.post("/images/{image_id}/build", status_code=202, response_model=Operation)
    async def build_image(image_id: str, request: BuildRequest | None = None) -> Operation:
        """Подать операцию `image.build` (с необязательными подменами и без шаблона)."""
        options = request or BuildRequest()
        try:
            return await service.submit_build(
                image_id, template=options.template, tool_overrides=options.tool_overrides
            )
        except CodeError as error:
            raise _translate(error) from error

    @router.post("/images/{image_id}/check", status_code=202, response_model=Operation)
    async def check_image(image_id: str) -> Operation:
        """Подать операцию `image.check` — повтор проверок по сохранённому шаблону."""
        try:
            return await service.submit_check(image_id)
        except CodeError as error:
            raise _translate(error) from error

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
            raise _translate(error) from error

    return router


__all__ = ["BuildRequest", "build_pipeline_router"]
