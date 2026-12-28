"""Маршруты образов: список, чтение, сохранение, дублирование, переименование, удаление.

Проверка образа — операция рендера: `POST /images/{id}/validate` отвечает `202`
и объектом операции (`api/render.py`). Здесь этот путь не регистрируется:
одно поведение на одном маршруте.
Бизнес-логики нет; работа с файлами идёт через службу библиотеки, действия —
через `ImageActions` (T-3.9.2…4).
"""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Query
from pydantic import Field, JsonValue

from sbx_studio.api.library import DocumentEnvelope, call_service, envelope_of
from sbx_studio.library.image_actions import ImageActions
from sbx_studio.library.service import DocumentSummary, LibraryService
from sbx_studio.shared.models import CamelModel


class ImagePutRequest(CamelModel):
    """Тело PUT: документ формы и хеш файла, на котором основана правка."""

    document: dict[str, JsonValue]
    base_hash: str | None = Field(default=None, alias="baseHash")


class ImageDuplicateBody(CamelModel):
    """Тело POST /images/{id}/duplicate: имя копии и необязательное название."""

    id: str
    title: str | None = None


class ImageRenameBody(CamelModel):
    """Тело POST /images/{id}/rename: новое имя образа."""

    id: str


def build_images_router(service: LibraryService, actions: ImageActions | None = None) -> APIRouter:
    """Роутер образов текущей библиотеки: список, чтение, сохранение и действия."""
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

    if actions is not None:

        @router.post(
            "/images/{image_id}/duplicate",
            status_code=201,
            response_model=DocumentEnvelope,
            response_model_exclude_defaults=True,
        )
        async def duplicate_image(image_id: str, request: ImageDuplicateBody) -> DocumentEnvelope:
            def action() -> DocumentEnvelope:
                return envelope_of(actions.duplicate(image_id, request.id, request.title))

            return await asyncio.to_thread(call_service, action)

        @router.post(
            "/images/{image_id}/rename",
            response_model=DocumentEnvelope,
            response_model_exclude_defaults=True,
        )
        async def rename_image(image_id: str, request: ImageRenameBody) -> DocumentEnvelope:
            def action() -> DocumentEnvelope:
                return envelope_of(actions.rename(image_id, request.id))

            return await asyncio.to_thread(call_service, action)

        @router.delete("/images/{image_id}", status_code=204)
        async def delete_image(
            image_id: str,
            confirm_references: Annotated[bool, Query(alias="confirmReferences")] = False,
        ) -> None:
            await asyncio.to_thread(
                call_service,
                lambda: actions.delete(image_id, confirm_references=confirm_references),
            )

    return router


__all__ = [
    "ImageDuplicateBody",
    "ImagePutRequest",
    "ImageRenameBody",
    "build_images_router",
]
