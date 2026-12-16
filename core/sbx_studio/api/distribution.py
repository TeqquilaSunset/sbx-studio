"""Маршруты шаблонов и таров: списки, удаление, экспорт, импорт (T-2.3.6..10).

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции. Логики
здесь нет: служба раздачи отдаёт списки и подаёт операции. Без клиента ``sbx``
отвечают 503 ``system.no_sbx`` все маршруты, кроме списка таров — он читает
каталог текущей библиотеки.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.errors import ApiError, not_found
from sbx_studio.api.library import translate_error
from sbx_studio.distribution.service import DistributionService
from sbx_studio.ops.models import Operation
from sbx_studio.pipeline.models import TarView, TemplateView
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError


class TemplateRemoveBody(CamelModel):
    """Тело POST удаления шаблона: ссылка `docker.io/library/<имя>:<версия>`."""

    reference: str = Field(min_length=1)


class TemplateImportBody(CamelModel):
    """Тело POST импорта тара: абсолютный путь к файлу `.tar`."""

    path: str = Field(min_length=1)


def _service_call[T](action: Callable[[], T]) -> T:
    try:
        return action()
    except CodeError as error:
        if error.body.code == "system.no_sbx":
            raise ApiError(
                503,
                "system.no_sbx",
                technical=error.body.technical or "sbx client is unavailable",
            ) from error
        raise translate_error(error) from error


def _submit(action: Callable[[], Operation]) -> Operation:
    try:
        return action()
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
        raise translate_error(error) from error


def build_dist_router(service: DistributionService) -> APIRouter:
    """Роутер шаблонов и таров; зависимости готовые — логики в api нет."""
    router = APIRouter()

    @router.get("/templates", response_model=list[TemplateView])
    async def list_templates() -> list[TemplateView]:
        """Список шаблонов хранилища sbx с образами и песочницами."""
        return await asyncio.to_thread(_service_call, service.templates)

    @router.post("/templates/remove", status_code=202, response_model=Operation)
    async def remove_template(request: TemplateRemoveBody) -> Operation:
        """Подать операцию удаления шаблона (без использующих песочниц)."""
        return _submit(lambda: service.submit_remove(request.reference))

    @router.post("/images/{image_id}/export", status_code=202, response_model=Operation)
    async def export_image(image_id: str) -> Operation:
        """Подать операцию экспорта образа в тар через чистую песочницу."""
        return _submit(lambda: service.submit_export(image_id))

    @router.post("/templates/import", status_code=202, response_model=Operation)
    async def import_template(request: TemplateImportBody) -> Operation:
        """Подать операцию импорта тара шаблона."""
        return _submit(lambda: service.submit_import(request.path))

    @router.get("/tars", response_model=list[TarView])
    async def list_tars() -> list[TarView]:
        """Список таров текущей библиотеки; без sbx тоже работает."""
        return await asyncio.to_thread(_service_call, service.tars)

    return router


__all__ = [
    "TemplateImportBody",
    "TemplateRemoveBody",
    "build_dist_router",
]
