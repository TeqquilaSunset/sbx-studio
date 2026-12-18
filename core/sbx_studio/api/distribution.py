"""Маршруты шаблонов и таров: списки, удаление, экспорт, импорт, копирование,
релиз GitHub и zip кита (T-2.3.6..10, T-3.5.1..3).

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции. Логики
здесь нет: служба раздачи отдаёт списки, подаёт операции, сообщает статус `gh`
и упаковывает кит. Без клиента ``sbx`` отвечают 503 ``system.no_sbx`` маршруты,
которым нужен ``sbx``; список таров, копирование, публикация, статус `gh` и zip
кита работают из библиотеки и локальных средств.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.errors import ApiError, not_found
from sbx_studio.api.library import translate_error
from sbx_studio.distribution.service import DistributionService
from sbx_studio.ops.models import Operation
from sbx_studio.pipeline.models import KitZipView, ReleaseStatus, TarView, TemplateView
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError


class TemplateRemoveBody(CamelModel):
    """Тело POST удаления шаблона: ссылка `docker.io/library/<имя>:<версия>`."""

    reference: str = Field(min_length=1)


class TemplateImportBody(CamelModel):
    """Тело POST импорта тара: абсолютный путь к файлу `.tar`."""

    path: str = Field(min_length=1)


class TarCopyBody(CamelModel):
    """Тело POST копирования тара: папка назначения и подтверждение облачной папки."""

    destination: str = Field(min_length=1)
    confirmed: bool = False


class TarPublishBody(CamelModel):
    """Тело POST публикации релиза GitHub: тары, репозиторий, тег и перезапись тега."""

    names: list[str]
    repository: str
    tag: str
    title: str = ""
    notes: str = ""
    replace: bool = False
    confirmed_tag: str | None = None


class KitPublishBody(CamelModel):
    """Тело POST публикации кита v3: OCI-хранилище, перезапись тега и подтверждение."""

    store: str = Field(min_length=1)
    replace: bool = False
    confirmed_tag: str | None = None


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
        if error.body.code == "render.image_not_found":
            raise not_found(
                error.body.code,
                params=dict(error.body.params),
                technical=error.body.technical,
            ) from error
        raise translate_error(error) from error


def _translate_submit(error: CodeError) -> ApiError:
    """Ошибка подачи операции → ошибка API: нет sbx и сборщика — 503, не найдено — 404."""
    if error.body.code == "system.no_sbx":
        return ApiError(
            503,
            "system.no_sbx",
            technical=error.body.technical or "sbx client is unavailable",
        )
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
    if error.body.code in ("render.image_not_found", "tar.not_found"):
        return not_found(
            error.body.code,
            params=dict(error.body.params),
            technical=error.body.technical,
        )
    return translate_error(error)


def _submit(action: Callable[[], Operation]) -> Operation:
    try:
        return action()
    except CodeError as error:
        raise _translate_submit(error) from error


async def _submit_async(action: Callable[[], Awaitable[Operation]]) -> Operation:
    try:
        return await action()
    except CodeError as error:
        raise _translate_submit(error) from error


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

    @router.post("/tars/{name}/copy", status_code=202, response_model=Operation)
    async def copy_tar(name: str, request: TarCopyBody) -> Operation:
        """Подать операцию копирования тара в папку с проверкой суммы."""
        return _submit(
            lambda: service.submit_copy(name, request.destination, confirmed=request.confirmed)
        )

    @router.post("/tars/publish", status_code=202, response_model=Operation)
    async def publish_tars(request: TarPublishBody) -> Operation:
        """Подать операцию публикации релиза GitHub."""
        return _submit(
            lambda: service.submit_publish(
                names=list(request.names),
                repository=request.repository,
                tag=request.tag,
                title=request.title,
                notes=request.notes,
                replace=request.replace,
                confirmed_tag=request.confirmed_tag,
            )
        )

    @router.get("/tars", response_model=list[TarView])
    async def list_tars() -> list[TarView]:
        """Список таров текущей библиотеки; без sbx тоже работает."""
        return await asyncio.to_thread(_service_call, service.tars)

    @router.get("/release/status", response_model=ReleaseStatus)
    async def release_status() -> ReleaseStatus:
        """Наличие `gh` и вход в GitHub; сети не требует."""
        return await asyncio.to_thread(_service_call, service.release_status)

    @router.post("/images/{image_id}/kit/zip", response_model=KitZipView)
    async def zip_kit(image_id: str) -> KitZipView:
        """Упаковать каталог кита образа в zip в папке раздачи."""
        return await asyncio.to_thread(_service_call, lambda: service.zip_kit(image_id))

    @router.post("/images/{image_id}/kit/publish", status_code=202, response_model=Operation)
    async def publish_kit(image_id: str, request: KitPublishBody) -> Operation:
        """Подать операцию публикации кита v3 в OCI-хранилище (`dist.push`)."""
        return await _submit_async(
            lambda: service.submit_publish_kit(
                image_id,
                request.store,
                replace=request.replace,
                confirmed_tag=request.confirmed_tag,
            )
        )

    return router


__all__ = [
    "KitPublishBody",
    "TarCopyBody",
    "TarPublishBody",
    "TemplateImportBody",
    "TemplateRemoveBody",
    "build_dist_router",
]
