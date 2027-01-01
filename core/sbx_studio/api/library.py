"""Маршруты библиотеки: список, текущая, файлы, исходники, проверка, браузер (4.8).

Модуль экспортирует функцию-сборщик роутера без префикса: префикс `/api/v1`
ставит тот, кто собирает приложение. Бизнес-логики здесь нет — только вызов
службы через `asyncio.to_thread` и перевод `CodeError` в `ApiError` со статусом.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Query
from pydantic import Field, JsonValue

from sbx_studio.api.errors import ApiError, conflict
from sbx_studio.library.browse import BrowseResult, browse
from sbx_studio.library.service import (
    FileNode,
    LibraryService,
    SourceFile,
)
from sbx_studio.ops.models import Operation
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, Issue

# Статусы по кодам ошибок службы; код без записи считается конфликтом состояния.
STATUS_BY_CODE: dict[str, int] = {
    "browse.access_denied": 403,
    "browse.not_found": 404,
    "build.destination_invalid": 409,
    "build.history_failed": 409,
    "build.not_found": 404,
    "company.profile_not_found": 404,
    "file.invalid": 400,
    "file.kind_invalid": 400,
    "file.not_found": 404,
    "file.not_text": 400,
    "file.unreadable": 400,
    "group.name_invalid": 400,
    "image.already_exists": 409,
    "image.delete_failed": 409,
    "image.in_use": 409,
    "image.name_invalid": 400,
    "image.rename_failed": 409,
    "library.already_attached": 409,
    "library.already_exists": 409,
    "library.file_changed": 409,
    "library.last_one": 409,
    "library.manifest_invalid": 400,
    "library.manifest_missing": 400,
    "library.name_invalid": 400,
    "library.no_current": 409,
    "library.not_empty": 409,
    "library.not_found": 404,
    "library.path_escape": 400,
    "library.path_invalid": 400,
    "library.validation_failed": 400,
    "network.group_in_use": 409,
    "pipeline.override_invalid": 400,
    "provider.name_invalid": 400,
    "render.image_not_found": 404,
    "render.zip_failed": 409,
    "store.already_present": 409,
    "store.ca_invalid": 409,
    "store.ca_missing": 409,
    "store.config_invalid": 409,
    "store.catalog_failed": 502,
    "store.catalog_timeout": 502,
    "store.credential_failed": 409,
    "store.index_conflict": 409,
    "store.kind_unsupported": 400,
    "store.name_invalid": 400,
    "store.not_found": 404,
    "store.passport_invalid": 409,
    "store.record_failed": 409,
    "store.release_not_found": 404,
    "store.replace_unconfirmed": 400,
    "store.secret_invalid": 400,
    "store.storage_corrupt": 409,
    "store.tag_exists": 409,
    "store.template_load_failed": 409,
    "store.tls_failed": 502,
    "store.transfer_failed": 502,
    "store.unauthorized": 502,
    "store.unreachable": 502,
    "store.version_invalid": 400,
    "yaml.unsupported": 409,
}


def translate_error(error: CodeError) -> ApiError:
    """Кодированная ошибка службы → ошибка API со статусом HTTP."""
    return ApiError(
        STATUS_BY_CODE.get(error.body.code, 409),
        error.body.code,
        params=dict(error.body.params),
        technical=error.body.technical,
        details=list(error.body.details),
        hints=list(error.body.hints),
    )


def call_service[T](action: Callable[[], T]) -> T:
    """Синхронный вызов службы с переводом ошибок; из эндпоинта — через to_thread."""
    try:
        return action()
    except CodeError as error:
        raise translate_error(error) from error


class LibraryCreateRequest(CamelModel):
    """Тело POST /libraries: путь и признак «создать со стартовым набором»."""

    path: str = Field(min_length=1)
    name: str | None = None
    create: bool


class LibraryRenameRequest(CamelModel):
    """Тело PATCH /libraries/{id}.

    Предел длины проверяет служба: слишком длинное имя даёт кодированную
    `library.name_invalid` (400), а не сырую ошибку проверки модели.
    """

    name: str = Field(min_length=1)


class LibraryOut(CamelModel):
    """Библиотека в списке."""

    id: str
    name: str
    path: str
    is_current: bool


class CurrentLibraryOut(CamelModel):
    """Текущая библиотека: свойства, манифест, счётчики и число битых файлов.

    ``brokenCount`` — файлы документов, не прошедшие чтение: в счётчики разделов
    они не входят, интерфейс показывает их отдельно со ссылкой на проверку.
    """

    id: str
    name: str
    path: str
    manifest: dict[str, JsonValue]
    counters: dict[str, int]
    broken_count: int = 0


class ValidateOut(CamelModel):
    """Результат проверки: ошибки в ``issues``, предупреждения — в ``warnings``."""

    ok: bool
    issues: list[Issue]
    warnings: list[Issue] = Field(default_factory=list)


class SourcePutRequest(CamelModel):
    """Тело PUT исходника: путь файла, текст и хеш файла, на котором основана правка."""

    path: str = Field(min_length=1)
    content: str
    base_hash: str | None = Field(default=None, alias="baseHash")


class DocumentEnvelope(CamelModel):
    """Документ с хешем и временем изменения — общий вид чтения и записи."""

    document: dict[str, JsonValue]
    hash: str
    modified_at: str
    warnings: list[Issue] = Field(default_factory=list)


def envelope_of(document: Any) -> DocumentEnvelope:
    """Собирает конверт из LibraryDocument службы."""
    return DocumentEnvelope(
        document=document.document_json(),
        hash=document.hash,
        modified_at=document.modified_at,
        warnings=list(getattr(document, "warnings", []) or []),
    )


def build_library_router(
    service: LibraryService,
    library_check: Callable[[], Awaitable[Operation]] | None = None,
) -> APIRouter:
    """Роутер библиотеки, списков библиотек и браузера каталогов.

    `library_check` подключает проверку библиотеки как операцию (`POST
    /library/check`, 202 и объект операции — 10.9); подача приходит готовой
    от службы рендера, логики в api нет.
    """
    router = APIRouter()

    @router.get("/libraries")
    async def list_libraries() -> list[LibraryOut]:
        def action() -> list[LibraryOut]:
            return [
                LibraryOut(id=info.id, name=info.name, path=info.path, is_current=info.is_current)
                for info in service.list_libraries()
            ]

        return await asyncio.to_thread(call_service, action)

    @router.post("/libraries", status_code=201)
    async def create_or_attach_library(request: LibraryCreateRequest) -> LibraryOut:
        path = Path(request.path)

        def action() -> LibraryOut:
            info = (
                service.create_library(path, request.name)
                if request.create
                else service.attach_library(path, request.name)
            )
            return LibraryOut(
                id=info.id, name=info.name, path=info.path, is_current=info.is_current
            )

        return await asyncio.to_thread(call_service, action)

    @router.patch("/libraries/{library_id}")
    async def rename_library(library_id: str, request: LibraryRenameRequest) -> LibraryOut:
        def action() -> LibraryOut:
            info = service.rename_library(library_id, request.name)
            return LibraryOut(
                id=info.id, name=info.name, path=info.path, is_current=info.is_current
            )

        return await asyncio.to_thread(call_service, action)

    @router.delete("/libraries/{library_id}", status_code=204)
    async def remove_library(library_id: str) -> None:
        def action() -> None:
            service.remove_library(library_id)

        await asyncio.to_thread(call_service, action)

    @router.get("/library")
    async def current_library() -> CurrentLibraryOut:
        def action() -> CurrentLibraryOut:
            library = service.current()
            manifest = library.manifest()
            counters, broken = library.counts_and_broken()
            return CurrentLibraryOut(
                id=library.id,
                name=library.name,
                path=str(library.root),
                manifest=manifest.document_json(),
                counters=counters,
                broken_count=broken,
            )

        return await asyncio.to_thread(call_service, action)

    @router.get("/library/files")
    async def library_files() -> FileNode:
        def action() -> FileNode:
            return service.current().files_tree()

        return await asyncio.to_thread(call_service, action)

    @router.get("/library/files/source")
    async def library_file_source(path: str = Query(min_length=1)) -> SourceFile:
        def action() -> SourceFile:
            return service.current().source(path)

        return await asyncio.to_thread(call_service, action)

    @router.put("/library/files/source")
    async def write_library_file_source(request: SourcePutRequest) -> SourceFile:
        def action() -> SourceFile:
            return service.current().write_source(request.path, request.content, request.base_hash)

        return await asyncio.to_thread(call_service, action)

    @router.post(
        "/library/validate", response_model=ValidateOut, response_model_exclude_defaults=True
    )
    async def validate_library() -> ValidateOut:
        def action() -> ValidateOut:
            result = service.current().validate()
            return ValidateOut(
                ok=result.ok,
                issues=list(result.issues),
                warnings=list(result.warnings),
            )

        return await asyncio.to_thread(call_service, action)

    if library_check is not None:

        @router.post("/library/check", status_code=202)
        async def check_library() -> Operation:
            """Проверка библиотеки как операция: шаги и журнал у двигателя (T-1.6.5)."""
            if not any(info.is_current for info in service.list_libraries()):
                raise conflict("library.no_current")
            return await library_check()

    @router.get("/browse")
    async def browse_directories(path: str | None = Query(default=None)) -> BrowseResult:
        def action() -> BrowseResult:
            return browse(path)

        return await asyncio.to_thread(call_service, action)

    return router


__all__ = [
    "STATUS_BY_CODE",
    "DocumentEnvelope",
    "LibraryOut",
    "SourcePutRequest",
    "ValidateOut",
    "build_library_router",
    "call_service",
    "envelope_of",
    "translate_error",
]
