"""Маршруты рендера и проверки образов: операции и последний рендер (10.9).

Без бизнес-логики: маршруты переводят ошибки службы в вид API и отдают
объекты операций. Роутер собирается без префикса; приложение монтирует его
под `/api/v1`.
"""

from __future__ import annotations

from typing import NoReturn

from fastapi import APIRouter

from sbx_studio.api.errors import not_found
from sbx_studio.ops.models import Operation
from sbx_studio.render.operations import RenderService
from sbx_studio.shared.problems import CodeError


def build_render_router(service: RenderService) -> APIRouter:
    """Маршруты рендера: запуск операций и чтение render.json."""
    router = APIRouter()

    def _as_not_found(error: CodeError) -> NoReturn:
        # Код ошибки службы переиспользуется: интерфейс переводит его по словарю.
        raise not_found(
            error.body.code,
            params=dict(error.body.params),
            technical=error.body.technical,
            details=error.body.details,
        )

    @router.post("/images/{image_id}/render", status_code=202, response_model=Operation)
    async def submit_render(image_id: str) -> Operation:
        try:
            service.ensure_image(image_id)
        except CodeError as error:
            _as_not_found(error)
        return await service.submit_render(image_id)

    @router.post("/images/{image_id}/validate", status_code=202, response_model=Operation)
    async def submit_validate(image_id: str) -> Operation:
        try:
            service.ensure_image(image_id)
        except CodeError as error:
            _as_not_found(error)
        return await service.submit_validate(image_id)

    @router.get("/images/{image_id}/render", response_model=dict[str, object])
    async def read_render(image_id: str) -> dict[str, object]:
        try:
            return service.read_manifest(image_id)
        except CodeError as error:
            _as_not_found(error)

    return router
