"""Маршруты провайдеров: список библиотеки, активный провайдер и переключение (FR-PRV-01/04).

Тонкий слой без бизнес-логики: вызовы службы уходят в поток, ``CodeError``
переводится в ``ApiError`` со статусом HTTP по таблице кодов. Список
провайдеров работает без клиента ``sbx`` (``keyPresent: null``); маршруты
песочницы без клиента отвечают 503 ``system.no_sbx``.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable

from fastapi import APIRouter

from sbx_studio.api.errors import ApiError
from sbx_studio.ops.models import Operation
from sbx_studio.providers.models import ProviderView, SandboxProvider
from sbx_studio.providers.service import ProviderService
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError

STATUS_BY_CODE: dict[str, int] = {
    "library.no_current": 409,
    "sandbox.not_found": 404,
    "system.no_sbx": 503,
}


class ProviderSwitchRequest(CamelModel):
    """Тело POST /sandboxes/{name}/provider: имя провайдера или null (образ)."""

    name: str | None = None


def translate_error(error: CodeError) -> ApiError:
    """Кодированная ошибка службы → ошибка API со статусом по коду."""
    return ApiError(
        STATUS_BY_CODE.get(error.body.code, 409),
        error.body.code,
        params=dict(error.body.params),
        technical=error.body.technical,
        details=list(error.body.details),
        hints=list(error.body.hints),
        output=error.body.output,
    )


def _call[T](action: Callable[[], T]) -> T:
    try:
        return action()
    except CodeError as error:
        raise translate_error(error) from error


def build_providers_router(service: ProviderService) -> APIRouter:
    """Роутер провайдеров; префикс версии добавляет корень композиции."""
    router = APIRouter()

    @router.get("/providers", response_model=list[ProviderView])
    async def list_providers() -> list[ProviderView]:
        return await asyncio.to_thread(_call, service.views)

    @router.get("/sandboxes/{name}/provider", response_model=SandboxProvider)
    async def sandbox_provider(name: str) -> SandboxProvider:
        return await asyncio.to_thread(_call, lambda: service.sandbox_provider(name))

    @router.post(
        "/sandboxes/{name}/provider",
        status_code=202,
        response_model=Operation,
    )
    async def switch_provider(name: str, request: ProviderSwitchRequest) -> Operation:
        return _call(lambda: service.submit_switch(name, request.name))

    return router


__all__ = [
    "STATUS_BY_CODE",
    "ProviderSwitchRequest",
    "build_providers_router",
    "translate_error",
]
