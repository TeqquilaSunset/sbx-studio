"""Маршруты шаблонов и таров: списки, удаление, экспорт, импорт, копирование,
релиз GitHub и zip кита (T-2.3.6..10, T-3.5.1..3, T-3.12.14).

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции. Логики
здесь нет: служба раздачи отдаёт списки, подаёт операции, удаляет тары, сообщает
статус `gh` и упаковывает кит. Без клиента ``sbx`` отвечают 503 ``system.no_sbx``
маршруты, которым нужен ``sbx``; список таров, удаление, копирование, публикация,
статус `gh` и zip кита работают из библиотеки и локальных средств. Удаление таров
в демо-режиме — 409 ``system.demo``.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.deps import StateDep
from sbx_studio.api.errors import ApiError, not_found
from sbx_studio.api.library import translate_error
from sbx_studio.distribution.passport import parse_tar_name
from sbx_studio.distribution.service import MAX_PUBLISH_TARS, DistributionService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import ACTIVE_STATUSES, Operation
from sbx_studio.pipeline.models import (
    KitZipView,
    ReleaseStatus,
    TarRemoveResult,
    TarView,
    TemplateView,
)
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, Issue

#: Типы операций, работающие с тарами раздачи (T-3.12.14): пока идут, тар занят.
TAR_OPERATION_TYPES = frozenset({"image.export", "dist.copy", "dist.publish", "dist.push"})
#: Предел просмотра активных операций одного статуса при проверке занятости.
ACTIVE_OPERATION_SCAN_LIMIT = 1_000


class TemplateRemoveBody(CamelModel):
    """Тело POST удаления шаблона: ссылка `docker.io/library/<имя>:<версия>`."""

    reference: str = Field(min_length=1)


class TemplateImportBody(CamelModel):
    """Тело POST импорта тара: абсолютный путь к файлу `.tar` и замена образа."""

    path: str = Field(min_length=1)
    replace: bool = False


class TarCopyBody(CamelModel):
    """Тело POST копирования тара: папка назначения и подтверждение облачной папки."""

    destination: str = Field(min_length=1)
    confirmed: bool = False


class TarRemoveBody(CamelModel):
    """Тело POST удаления таров: имена файлов таров (1…MAX_PUBLISH_TARS)."""

    names: list[str] = Field(
        default_factory=list,
        json_schema_extra={
            "minItems": 1,
            "maxItems": MAX_PUBLISH_TARS,
            "items": {"type": "string", "minLength": 1, "maxLength": 255},
        },
    )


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


def _ensure_not_demo(state: Any, action: str) -> None:
    """Демо-режим: действие недоступно — 409 system.demo, как у хранилищ."""
    if state.demo:
        raise ApiError(
            409,
            "system.demo",
            params={"action": action},
            technical=f"distribution action {action} is unavailable in demo mode",
        )


def _validate_remove_names(names: list[str]) -> None:
    """Проверка списка имён таров: 1…MAX_PUBLISH_TARS, каждое 1…255 символов — 422."""
    details: list[Issue] = []
    if not 1 <= len(names) <= MAX_PUBLISH_TARS:
        too_many = len(names) > MAX_PUBLISH_TARS
        details.append(
            Issue(
                key="names",
                code="request.invalid_field",
                params={
                    "reason": "too_long" if too_many else "too_short",
                    "message": (
                        f"List should have at most {MAX_PUBLISH_TARS} items"
                        if too_many
                        else "List should have at least 1 item"
                    ),
                },
            )
        )
    for index, name in enumerate(names):
        if not 1 <= len(name) <= 255:
            too_long = len(name) > 255
            details.append(
                Issue(
                    key=f"names.{index}",
                    code="request.invalid_field",
                    params={
                        "reason": "string_too_long" if too_long else "string_too_short",
                        "message": (
                            "String should have at most 255 characters"
                            if too_long
                            else "String should have at least 1 character"
                        ),
                    },
                )
            )
    if details:
        raise ApiError(
            422,
            "request.invalid",
            technical="request validation failed",
            details=details,
        )


def _operation_tar_refs(operation: Operation) -> set[str]:
    """Имена таров, на которые ссылаются объект и параметры операции."""
    refs: set[str] = set()
    if operation.object:
        refs.update(part.strip() for part in operation.object.split(",") if part.strip())
    params = operation.params or {}
    name = params.get("name")
    if isinstance(name, str):
        refs.add(name)
    names = params.get("names")
    if isinstance(names, list):
        refs.update(item for item in names if isinstance(item, str))
    return refs


def _operation_touches_tar(operation: Operation, name: str) -> bool:
    """Работает ли операция с таром `name`: по имени файла или имени образа."""
    stem = name[:-4] if name.endswith(".tar") else name
    refs = _operation_tar_refs(operation)
    if name in refs or stem in refs:
        return True
    parsed = parse_tar_name(name)
    return (
        operation.type in ("image.export", "dist.push") and parsed is not None and parsed[0] in refs
    )


def _tar_is_busy(engine: OperationEngine, name: str) -> bool:
    """Есть ли активная операция, занимающая тар `name` (T-3.12.14)."""
    for status in ACTIVE_STATUSES:
        for operation in engine.list(limit=ACTIVE_OPERATION_SCAN_LIMIT, status=status):
            if operation.type in TAR_OPERATION_TYPES and _operation_touches_tar(operation, name):
                return True
    return False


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
        return _submit(lambda: service.submit_import(request.path, replace=request.replace))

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

    @router.post("/tars/remove", response_model=list[TarRemoveResult])
    async def remove_tars(request: TarRemoveBody, state: StateDep) -> list[TarRemoveResult]:
        """Удалить выбранные тары раздачи с суммами и паспортами (FR-DST-09)."""
        _validate_remove_names(request.names)
        _ensure_not_demo(state, "remove_tars")
        return await asyncio.to_thread(
            _service_call,
            lambda: service.remove_tars(
                list(request.names),
                lambda name: _tar_is_busy(service.engine, name),
            ),
        )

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
    "ACTIVE_OPERATION_SCAN_LIMIT",
    "TAR_OPERATION_TYPES",
    "KitPublishBody",
    "TarCopyBody",
    "TarPublishBody",
    "TarRemoveBody",
    "TemplateImportBody",
    "TemplateRemoveBody",
    "build_dist_router",
]
