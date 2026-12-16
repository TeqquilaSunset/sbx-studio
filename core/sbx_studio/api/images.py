"""Маршруты образов: список, чтение, сохранение.

Проверка образа — операция рендера: `POST /images/{id}/validate` отвечает `202`
и объектом операции (`api/render.py`). Здесь этот путь не регистрируется:
одно поведение на одном маршруте.
Бизнес-логики нет; работа с файлами идёт через службу библиотеки.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter
from pydantic import Field, JsonValue

from sbx_studio.api.library import DocumentEnvelope, call_service, envelope_of
from sbx_studio.library.service import DocumentSummary, LibraryService
from sbx_studio.shared.models import CamelModel


class ImagePutRequest(CamelModel):
    """Тело PUT: документ формы и хеш файла, на котором основана правка."""

    document: dict[str, JsonValue]
    base_hash: str | None = Field(default=None, alias="baseHash")


def build_images_router(service: LibraryService) -> APIRouter:
    """Роутер образов текущей библиотеки: список, чтение, сохранение."""
    router = APIRouter()

    @router.get("/images")
    async def list_images() -> list[DocumentSummary]:
        def action() -> list[DocumentSummary]:
            return service.current().list_documents("image")

        return await asyncio.to_thread(call_service, action)

    @router.get(
        "/images/{image_id}", response_model=DocumentEnvelope, response_model_exclude_defaults=True
    )
    async def read_image(image_id: str) -> DocumentEnvelope:
        def action() -> DocumentEnvelope:
            return envelope_of(service.current().read_document("image", image_id))

        return await asyncio.to_thread(call_service, action)

    @router.put(
        "/images/{image_id}", response_model=DocumentEnvelope, response_model_exclude_defaults=True
    )
    async def write_image(image_id: str, request: ImagePutRequest) -> DocumentEnvelope:
        def action() -> DocumentEnvelope:
            library = service.current()
            saved = library.write_document("image", image_id, request.document, request.base_hash)
            return envelope_of(saved)

        return await asyncio.to_thread(call_service, action)

    return router


__all__ = ["ImagePutRequest", "build_images_router"]
