"""Маршруты хранилищ образов: список, документ, создание/правка и удаление (T-3.1.1, FR-REG-01).

Тонкий слой без бизнес-логики: вызовы службы уходят в поток, ``CodeError``
переводится в ``ApiError`` со статусом HTTP общими помощниками библиотеки
(``call_service``, ``envelope_of``). Маршруты работают от библиотеки и не
требуют клиента ``sbx`` — в том числе в демо-режиме.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter
from pydantic import Field, JsonValue

from sbx_studio.api.library import DocumentEnvelope, call_service, envelope_of
from sbx_studio.registry.stores import StoreService, StoreSummary
from sbx_studio.shared.models import CamelModel


class StorePutRequest(CamelModel):
    """Тело PUT: документ формы, хеш основы и необязательное значение ключа.

    ``secret`` — только значение ключа реестра (FR-REG-02, FR-SEC-09); в
    документ, ответы и журналы оно не попадает и передаётся службе аргументом.
    """

    document: dict[str, JsonValue]
    base_hash: str | None = Field(default=None, alias="baseHash")
    secret: str | None = None


def build_stores_router(service: StoreService) -> APIRouter:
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

    return router


__all__ = ["StorePutRequest", "build_stores_router"]
