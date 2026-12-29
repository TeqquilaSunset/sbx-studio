"""Маршруты хранилищ образов: список, документ, создание/правка, удаление,
проверка, каталог, публикация, импорт и список публикаций (T-3.1.1, T-3.1.7,
T-3.1.8).

Тонкий слой без бизнес-логики: вызовы службы уходят в поток или ожидаются у
службы операций, ``CodeError`` переводится в ``ApiError`` со статусом HTTP
общими помощниками библиотеки (``call_service``, ``envelope_of``,
``translate_error``). Нет клиента ``sbx`` — 503 ``system.no_sbx``; демо-режим —
409 ``system.demo``; клиентские ошибки хранилищ — 502 по таблице кодов.
"""

from __future__ import annotations

import asyncio
import contextlib
from typing import TYPE_CHECKING

from fastapi import APIRouter, Query, Request
from pydantic import Field, JsonValue

from sbx_studio.api.errors import ApiError
from sbx_studio.api.library import (
    DocumentEnvelope,
    call_service,
    envelope_of,
    translate_error,
)
from sbx_studio.ops.models import Operation
from sbx_studio.registry.operations import PublicationView, StoreCatalog, StorePublishPreview
from sbx_studio.registry.passport import (
    StorePassportService,
    StoreReleasePassport,
    StoreUseResult,
)
from sbx_studio.registry.stores import StoreService, StoreSummary
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError

if TYPE_CHECKING:
    from sbx_studio.registry.operations import RegistryOperations


class StorePutRequest(CamelModel):
    """Тело PUT: документ формы, хеш основы и необязательное значение ключа.

    ``secret`` — только значение ключа реестра (FR-REG-02, FR-SEC-09); в
    документ, ответы и журналы оно не попадает и передаётся службе аргументом.
    """

    document: dict[str, JsonValue]
    base_hash: str | None = Field(default=None, alias="baseHash")
    secret: str | None = None


class StorePublishBody(CamelModel):
    """Тело POST публикации: образ, версия, перезапись тега и подтверждение."""

    image: str = Field(min_length=1)
    version: str | None = None
    replace: bool = False
    confirmed_tag: str | None = None


class StoreFetchBody(CamelModel):
    """Тело POST импорта выпуска: образ и версия."""

    image: str = Field(min_length=1)
    version: str = Field(min_length=1)


class StoreUseBody(CamelModel):
    """Тело POST «использовать без загрузки»: образ, версия и замена образа."""

    image: str = Field(min_length=1)
    version: str = Field(min_length=1)
    replace: bool = False


#: Период проверки отключения клиента во время чтения каталога, секунды.
CATALOG_DISCONNECT_CHECK_S = 0.5


def _translate(error: CodeError) -> ApiError:
    """Ошибка службы хранилищ → ошибка API; нет клиента sbx — 503."""
    if error.body.code == "system.no_sbx":
        return ApiError(
            503,
            "system.no_sbx",
            technical=error.body.technical or "sbx client is unavailable",
        )
    if error.body.code == "store.passport_unavailable":
        return ApiError(
            404,
            error.body.code,
            params=dict(error.body.params),
            technical=error.body.technical,
            details=list(error.body.details),
            hints=list(error.body.hints),
            output=error.body.output,
        )
    return translate_error(error)


def build_stores_router(
    service: StoreService,
    operations: RegistryOperations | None = None,
    passports: StorePassportService | None = None,
) -> APIRouter:
    """Роутер хранилищ текущей библиотеки; префикс версии добавляет композиция."""
    router = APIRouter()

    @router.get("/stores", response_model=list[StoreSummary])
    async def list_stores() -> list[StoreSummary]:
        return await asyncio.to_thread(call_service, service.list_stores)

    @router.get(
        "/stores/{store_id}",
        response_model=DocumentEnvelope,
        response_model_exclude_defaults=True,
    )
    async def read_store(store_id: str) -> DocumentEnvelope:
        def action() -> DocumentEnvelope:
            return envelope_of(service.read_store(store_id))

        return await asyncio.to_thread(call_service, action)

    @router.put(
        "/stores/{store_id}",
        response_model=DocumentEnvelope,
        response_model_exclude_defaults=True,
    )
    async def write_store(store_id: str, request: StorePutRequest) -> DocumentEnvelope:
        def action() -> DocumentEnvelope:
            saved = service.write_store(
                store_id, request.document, request.base_hash, secret=request.secret
            )
            return envelope_of(saved)

        return await asyncio.to_thread(call_service, action)

    @router.delete("/stores/{store_id}", status_code=204)
    async def delete_store(store_id: str) -> None:
        await asyncio.to_thread(call_service, lambda: service.delete_store(store_id))

    if operations is not None:

        @router.post("/stores/{store_id}/check", status_code=202, response_model=Operation)
        async def check_store(store_id: str) -> Operation:
            """Подать операцию проверки соединения по шагам."""
            try:
                return operations.submit_check(store_id)
            except CodeError as error:
                raise _translate(error) from error

        @router.get("/stores/{store_id}/publish-preview", response_model=StorePublishPreview)
        async def publish_preview(
            store_id: str,
            image: str = Query(min_length=1),
            version: str | None = Query(default=None),
        ) -> StorePublishPreview:
            """Состав паспорта выпуска до подтверждения публикации."""
            try:
                return await operations.publish_preview(store_id, image, version)
            except CodeError as error:
                raise _translate(error) from error

        @router.get("/stores/{store_id}/catalog", response_model=StoreCatalog)
        async def store_catalog(store_id: str, request: Request) -> StoreCatalog:
            """Каталог хранилища с отметками наличия и публикации.

            Пока идёт чтение, запрос раз в 0,5 с проверяет отключение клиента;
            после отключения чтение останавливается между репозиториями, тегами
            и страницами каталога, клиент закрывает соединение.
            """
            cancelled = asyncio.Event()

            async def watch_disconnect() -> None:
                while not cancelled.is_set():
                    if await request.is_disconnected():
                        cancelled.set()
                        return
                    await asyncio.sleep(CATALOG_DISCONNECT_CHECK_S)

            watcher = asyncio.create_task(watch_disconnect())
            try:
                return await operations.catalog(store_id, is_cancelled=cancelled.is_set)
            except CodeError as error:
                raise _translate(error) from error
            finally:
                watcher.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await watcher

        if passports is not None:

            @router.get("/stores/{store_id}/catalog/passport", response_model=StoreReleasePassport)
            async def release_passport(
                store_id: str,
                image: str = Query(min_length=1),
                version: str = Query(min_length=1),
            ) -> StoreReleasePassport:
                """Паспорт выпуска из хранилища до импорта, без скачивания тара."""
                try:
                    return await passports.read_passport(store_id, image, version)
                except CodeError as error:
                    raise _translate(error) from error

            @router.post("/stores/{store_id}/use", response_model=StoreUseResult)
            async def use_release(store_id: str, request: StoreUseBody) -> StoreUseResult:
                """Создать образ библиотеки по выпуску реестра без загрузки тара."""
                try:
                    return await passports.use_release(
                        store_id, request.image, request.version, replace=request.replace
                    )
                except CodeError as error:
                    raise _translate(error) from error

        @router.post("/stores/{store_id}/publish", status_code=202, response_model=Operation)
        async def publish_store(store_id: str, request: StorePublishBody) -> Operation:
            """Подать операцию публикации образа в хранилище."""
            try:
                return await operations.submit_publish(
                    store_id,
                    request.image,
                    request.version,
                    replace=request.replace,
                    confirmed_tag=request.confirmed_tag,
                )
            except CodeError as error:
                raise _translate(error) from error

        @router.post("/stores/{store_id}/fetch", status_code=202, response_model=Operation)
        async def fetch_store(store_id: str, request: StoreFetchBody) -> Operation:
            """Подать операцию импорта выпуска из хранилища."""
            try:
                return await operations.submit_fetch(store_id, request.image, request.version)
            except CodeError as error:
                raise _translate(error) from error

        @router.get("/publications", response_model=list[PublicationView])
        async def list_publications(
            image: str | None = Query(default=None),
            store: str | None = Query(default=None),
        ) -> list[PublicationView]:
            """Записи о публикациях текущей библиотеки с отметкой устаревания."""
            try:
                return await operations.publications(image=image, store=store)
            except CodeError as error:
                raise _translate(error) from error

    return router


__all__ = [
    "StoreFetchBody",
    "StorePublishBody",
    "StorePutRequest",
    "StoreUseBody",
    "build_stores_router",
]
