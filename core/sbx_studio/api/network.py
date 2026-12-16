"""Маршруты сетевых групп: список, чтение, сохранение с комментариями, удаление.

Бизнес-логики нет: служба библиотеки валидирует документ и вливает его в узел
с сохранением комментариев; при ссылках на группу удаление даёт 409 с
подробностями «кто ссылается» (FR-LIB-03, FR-NET-03).
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter
from pydantic import Field, JsonValue

from sbx_studio.api.library import DocumentEnvelope, call_service, envelope_of
from sbx_studio.library.service import DocumentSummary, LibraryService
from sbx_studio.shared.models import CamelModel


class DocumentPutRequest(CamelModel):
    """Тело PUT: документ формы и хеш файла, на котором основана правка."""

    document: dict[str, JsonValue]
    base_hash: str | None = Field(default=None, alias="baseHash")


def build_network_router(service: LibraryService) -> APIRouter:
    """Роутер сетевых групп текущей библиотеки."""
    router = APIRouter()

    @router.get("/network/groups")
    async def list_groups() -> list[DocumentSummary]:
        def action() -> list[DocumentSummary]:
            return service.current().list_documents("group")

        return await asyncio.to_thread(call_service, action)

    @router.get(
        "/network/groups/{group_id}",
        response_model=DocumentEnvelope,
        response_model_exclude_defaults=True,
    )
    async def read_group(group_id: str) -> DocumentEnvelope:
        def action() -> DocumentEnvelope:
            return envelope_of(service.current().read_document("group", group_id))

        return await asyncio.to_thread(call_service, action)

    @router.put(
        "/network/groups/{group_id}",
        response_model=DocumentEnvelope,
        response_model_exclude_defaults=True,
    )
    async def write_group(group_id: str, request: DocumentPutRequest) -> DocumentEnvelope:
        def action() -> DocumentEnvelope:
            library = service.current()
            saved = library.write_document("group", group_id, request.document, request.base_hash)
            return envelope_of(saved)

        return await asyncio.to_thread(call_service, action)

    @router.delete("/network/groups/{group_id}", status_code=204)
    async def delete_group(group_id: str) -> None:
        def action() -> None:
            service.current().delete_document("group", group_id)

        await asyncio.to_thread(call_service, action)

    return router


__all__ = ["DocumentPutRequest", "build_network_router"]
