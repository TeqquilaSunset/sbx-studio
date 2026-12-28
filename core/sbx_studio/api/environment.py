"""Маршруты переменных окружения: эффективные переменные образа и фактические песочницы.

Тонкий слой без бизнес-логики: чтение идёт в потоке. Эффективные переменные
образа считаются из библиотеки и каталога и работают без клиента ``sbx``
(FR-ENV-03); отсутствующий образ — 404 ``render.image_not_found``. Фактические
переменные требуют клиента ``sbx`` (503 ``system.no_sbx``) и не будят
остановленную песочницу (409 ``env.sandbox_stopped``, FR-ENV-05). Список
отдаёт секретоподобные значения под маской; настоящее значение одной
переменной возвращает только ``POST /sandboxes/{name}/env/reveal``.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.errors import ApiError, not_found
from sbx_studio.api.library import translate_error
from sbx_studio.catalogs import load_catalogs
from sbx_studio.environment.env import (
    EnvEntry,
    SandboxEnv,
    SandboxEnvValue,
    image_effective_env,
)
from sbx_studio.environment.service import VAR_NOT_FOUND_CODE, EnvironmentService
from sbx_studio.library.service import LibraryService
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody

STATUS_BY_CODE: dict[str, int] = {
    "env.sandbox_stopped": 409,
    VAR_NOT_FOUND_CODE: 404,
    "sandbox.not_found": 404,
    "system.no_sbx": 503,
}


class EnvRevealRequest(CamelModel):
    """Тело POST /sandboxes/{name}/env/reveal: имя переменной для показа."""

    # Имя уходит аргументом команды в песочницу: только буквы, цифры и
    # подчёркивание, с буквы или подчёркивания — не может стать ключом команды.
    name: str = Field(min_length=1, pattern=r"^[A-Za-z_][A-Za-z0-9_]*$")


def _translate(error: CodeError) -> ApiError:
    status = STATUS_BY_CODE.get(error.body.code, 409)
    return ApiError(
        status,
        error.body.code,
        params=dict(error.body.params),
        technical=error.body.technical,
        details=list(error.body.details),
        hints=list(error.body.hints),
        output=error.body.output,
    )


def _image_not_found(image_id: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.image_not_found",
            params={"name": image_id},
            technical=f"image {image_id} not found",
        )
    )


def build_environment_router(service: EnvironmentService, library: LibraryService) -> APIRouter:
    """Роутер переменных окружения; версию префиксом добавляет корень композиции."""
    router = APIRouter()

    @router.get(
        "/images/{image_id}/env",
        response_model=list[EnvEntry],
        response_model_exclude_defaults=True,
    )
    async def read_image_env(image_id: str) -> list[EnvEntry]:
        def read() -> list[EnvEntry]:
            try:
                image = library.current().read_document("image", image_id).model
            except CodeError as error:
                if error.body.code in ("file.not_found", "image.name_invalid"):
                    raise _image_not_found(image_id) from error
                raise
            return image_effective_env(image, load_catalogs())

        try:
            return await asyncio.to_thread(read)
        except CodeError as error:
            if error.body.code == "render.image_not_found":
                raise not_found(
                    error.body.code,
                    params=dict(error.body.params),
                    technical=error.body.technical,
                ) from error
            raise translate_error(error) from error

    @router.get("/sandboxes/{name}/env", response_model=SandboxEnv)
    async def read_sandbox_env(name: str) -> SandboxEnv:
        def read() -> SandboxEnv:
            try:
                return service.sandbox_env(name)
            except CodeError as error:
                raise _translate(error) from error

        return await asyncio.to_thread(read)

    @router.post("/sandboxes/{name}/env/reveal", response_model=SandboxEnvValue)
    async def reveal_sandbox_env(name: str, request: EnvRevealRequest) -> SandboxEnvValue:
        """Показать настоящее значение одной переменной (FR-ENV-05)."""

        def read() -> SandboxEnvValue:
            try:
                return service.reveal_env(name, request.name)
            except CodeError as error:
                raise _translate(error) from error

        return await asyncio.to_thread(read)

    return router


__all__ = ["STATUS_BY_CODE", "EnvRevealRequest", "build_environment_router"]
