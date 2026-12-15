"""Маршруты образов: список, чтение, сохранение, проверка (рендер — пакет WP-1.6).

Бизнес-логики нет; сохранение и проверка идут через службу библиотеки.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter
from pydantic import Field, JsonValue

from sbx_studio.api.library import (
    DocumentEnvelope,
    ValidateOut,
    call_service,
    envelope_of,
)
from sbx_studio.library.service import DocumentSummary, LibraryService
from sbx_studio.library.validate import WARNING_CODES
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import Issue


class ImagePutRequest(CamelModel):
    """Тело PUT: документ формы и хеш файла, на котором основана правка."""

    document: dict[str, JsonValue]
    base_hash: str | None = Field(default=None, alias="baseHash")


def build_images_router(service: LibraryService, *, document_validate: bool = True) -> APIRouter:
    """Роутер образов текущей библиотеки.

    `document_validate` держит синхронную проверку документа
    (`POST /images/{id}/validate`, 200). В работающем ядре путь принадлежит
    операции рендера (`api/render.py`, 202 и объект операции) — та же проверка
    плюс проверка кита; дважды маршрут не регистрируется.
    """
    router = APIRouter()

    @router.get("/images")
    async def list_images() -> list[DocumentSummary]:
        def action() -> list[DocumentSummary]:
            return service.current().list_documents("image")

        return await asyncio.to_thread(call_service, action)

    @router.get("/images/{image_id}")
    async def read_image(image_id: str) -> DocumentEnvelope:
        def action() -> DocumentEnvelope:
            return envelope_of(service.current().read_document("image", image_id))

        return await asyncio.to_thread(call_service, action)

    @router.put("/images/{image_id}")
    async def write_image(image_id: str, request: ImagePutRequest) -> DocumentEnvelope:
        def action() -> DocumentEnvelope:
            library = service.current()
            saved = library.write_document("image", image_id, request.document, request.base_hash)
            return envelope_of(saved)

        return await asyncio.to_thread(call_service, action)

    if document_validate:

        @router.post("/images/{image_id}/validate")
        async def validate_image(image_id: str) -> ValidateOut:
            def action() -> ValidateOut:
                library = service.current()
                result = library.validate()
                relative = f"images/{image_id}.yaml"
                issues: list[Issue] = [issue for issue in result.issues if issue.file == relative]
                # Успех определяют только проблемы этого файла; предупреждения не считают ошибкой.
                ok = all(issue.code in WARNING_CODES for issue in issues)
                return ValidateOut(ok=ok, issues=issues)

            return await asyncio.to_thread(call_service, action)

    return router


__all__ = ["ImagePutRequest", "build_images_router"]
