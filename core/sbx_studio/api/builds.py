"""Маршруты истории сборок: список, запись, журнал, трассировка, экспорт, удаление.

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции. Логики
здесь нет: служба истории читает записи `docker buildx history` сборщика
приложения (T-3.5.4, FR-IMG-18). Ошибки разбора и ссылок переводятся в
статусы из таблицы кодов, недоступный Docker (`builder.*`) — 503.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable

from fastapi import APIRouter, Query, Response
from pydantic import Field

from sbx_studio.api.errors import ApiError
from sbx_studio.api.library import translate_error
from sbx_studio.pipeline.history import BuildHistoryService, BuildRecord, BuildRecordDetail
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError


class BuildList(CamelModel):
    """Ответ списка истории сборок."""

    items: list[BuildRecord]


class BuildExportBody(CamelModel):
    """Тело POST /builds/{ref}/export: папка назначения."""

    destination: str = Field(min_length=1)


class BuildExportOut(CamelModel):
    """Итог экспорта записи: путь созданного файла `.ddbuild`."""

    path: str


def _translate(error: CodeError) -> ApiError:
    if error.body.code.startswith("builder."):
        return ApiError(
            503,
            error.body.code,
            params=dict(error.body.params),
            technical=error.body.technical,
            details=list(error.body.details),
            hints=list(error.body.hints),
            output=error.body.output,
        )
    return translate_error(error)


def _call[T](action: Callable[[], T]) -> T:
    try:
        return action()
    except CodeError as error:
        raise _translate(error) from error


def build_builds_router(service: BuildHistoryService) -> APIRouter:
    """Роутер истории сборок; зависимости готовые — логики в api нет."""
    router = APIRouter()

    @router.get("/builds", response_model=BuildList)
    async def list_builds(limit: int = Query(default=20, ge=1, le=50)) -> BuildList:
        """Список записей сборщика (не больше `limit`)."""
        return await asyncio.to_thread(_call, lambda: BuildList(items=service.list_records(limit)))

    @router.get("/builds/{ref}", response_model=BuildRecordDetail)
    async def read_build(ref: str) -> BuildRecordDetail:
        """Подробная запись сборки."""
        return await asyncio.to_thread(_call, lambda: service.record(ref))

    @router.get("/builds/{ref}/log", response_class=Response)
    async def read_build_log(ref: str) -> Response:
        """Журнал записи как текст `text/plain; charset=utf-8`."""
        text = await asyncio.to_thread(_call, lambda: service.log(ref))
        return Response(content=text, media_type="text/plain; charset=utf-8")

    @router.get("/builds/{ref}/trace", response_class=Response)
    async def read_build_trace(ref: str) -> Response:
        """Трассировка OpenTelemetry записи как `application/json`."""
        text = await asyncio.to_thread(_call, lambda: service.trace(ref))
        return Response(content=text, media_type="application/json")

    @router.post("/builds/{ref}/export", response_model=BuildExportOut)
    async def export_build(ref: str, request: BuildExportBody) -> BuildExportOut:
        """Экспорт записи в файл `<папка>/<ref>.ddbuild`."""
        path = await asyncio.to_thread(_call, lambda: service.export(ref, request.destination))
        return BuildExportOut(path=path)

    @router.delete("/builds/{ref}", status_code=204)
    async def delete_build(ref: str) -> None:
        """Удаление записи сборщика."""
        await asyncio.to_thread(_call, lambda: service.remove(ref))

    return router


__all__ = [
    "BuildExportBody",
    "BuildExportOut",
    "BuildList",
    "build_builds_router",
]
