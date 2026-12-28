"""Маршруты рендера и проверки образов: операции и последний рендер (10.9).

Без бизнес-логики: маршруты переводят ошибки службы в вид API и отдают
объекты операций. Роутер собирается без префикса; приложение монтирует его
под `/api/v1`.
"""

from __future__ import annotations

import asyncio
from typing import Annotated, NoReturn, Protocol

from fastapi import APIRouter, Query

from sbx_studio.api.errors import bad_request, not_found
from sbx_studio.ops.models import Operation
from sbx_studio.render.file import RenderFile
from sbx_studio.render.operations import RenderRevision
from sbx_studio.shared.problems import CodeError


class RenderOperations(Protocol):
    """Поверхность службы рендера, нужная маршрутам.

    Её реализуют служба рендера (`render.operations.RenderService`) и адаптер
    корня композиции, который привязывает службу к текущей библиотеке.
    """

    def ensure_image(self, name: str) -> object: ...

    async def submit_render(self, name: str) -> Operation: ...

    async def submit_validate(self, name: str) -> Operation: ...

    def read_manifest(
        self, name: str, revision: RenderRevision = "current"
    ) -> dict[str, object]: ...

    def read_file(
        self, name: str, relative: str, revision: RenderRevision = "current"
    ) -> RenderFile: ...


def build_render_router(service: RenderOperations) -> APIRouter:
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
            # Чтение документа библиотеки — в потоке, как в остальных маршрутах.
            await asyncio.to_thread(service.ensure_image, image_id)
        except CodeError as error:
            _as_not_found(error)
        return await service.submit_render(image_id)

    @router.post("/images/{image_id}/validate", status_code=202, response_model=Operation)
    async def submit_validate(image_id: str) -> Operation:
        try:
            await asyncio.to_thread(service.ensure_image, image_id)
        except CodeError as error:
            _as_not_found(error)
        return await service.submit_validate(image_id)

    @router.get("/images/{image_id}/render", response_model=dict[str, object])
    async def read_render(image_id: str) -> dict[str, object]:
        try:
            return await asyncio.to_thread(service.read_manifest, image_id)
        except CodeError as error:
            _as_not_found(error)

    @router.get("/images/{image_id}/render/manifest", response_model=dict[str, object])
    async def read_render_manifest(
        image_id: str, revision: Annotated[RenderRevision, Query()] = "current"
    ) -> dict[str, object]:
        try:
            return await asyncio.to_thread(service.read_manifest, image_id, revision)
        except CodeError as error:
            _as_not_found(error)

    @router.get("/images/{image_id}/render/file", response_model=RenderFile)
    async def read_render_file(
        image_id: str,
        path: str = Query(...),
        revision: Annotated[RenderRevision, Query()] = "current",
    ) -> RenderFile:
        try:
            return await asyncio.to_thread(service.read_file, image_id, path, revision)
        except CodeError as error:
            if error.body.code == "render.file_path_invalid":
                raise bad_request(
                    error.body.code,
                    params=dict(error.body.params),
                    technical=error.body.technical,
                    details=error.body.details,
                ) from error
            _as_not_found(error)

    return router
