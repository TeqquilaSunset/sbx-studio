"""Маршруты провайдеров: список, документ, активный провайдер и переключение (FR-PRV-01/02/04).

Тонкий слой без бизнес-логики: вызовы службы уходят в поток, ``CodeError``
переводится в ``ApiError`` со статусом HTTP по таблице кодов. Список и
документ провайдера работают без клиента ``sbx``; маршруты песочницы без
клиента отвечают 503 ``system.no_sbx``.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable

from fastapi import APIRouter
from pydantic import Field, JsonValue

from sbx_studio.api.errors import ApiError
from sbx_studio.api.library import DocumentEnvelope, envelope_of
from sbx_studio.ops.models import Operation
from sbx_studio.providers.models import ProviderModelsFetched, ProviderView, SandboxProvider
from sbx_studio.providers.service import ProviderService
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody

STATUS_BY_CODE: dict[str, int] = {
    "file.invalid": 400,
    "file.not_found": 404,
    "file.not_text": 400,
    "file.unreadable": 400,
    "library.file_changed": 409,
    "library.no_current": 409,
    "library.validation_failed": 400,
    "provider.name_invalid": 400,
    "provider.not_found": 404,
    "sandbox.not_found": 404,
    "system.no_sbx": 503,
    "yaml.unsupported": 409,
}


class ProviderSwitchRequest(CamelModel):
    """Тело POST /sandboxes/{name}/provider: имя провайдера или null (образ)."""

    name: str | None = None


class ProviderModelsFetchRequest(CamelModel):
    """Тело POST /providers/{name}/models/fetch: из какой работающей песочницы идти к серверу."""

    sandbox: str


class ProviderPutRequest(CamelModel):
    """Тело PUT документа провайдера: документ формы и хеш файла-основы."""

    document: dict[str, JsonValue]
    base_hash: str | None = Field(default=None, alias="baseHash")


def _provider_not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="provider.not_found",
            params={"value": name},
            technical=f"provider {name} not found in library",
        )
    )


def _check_body_name(name: str, document: dict[str, JsonValue]) -> None:
    """Имя провайдера в теле, если задано, обязано совпадать с путём."""
    for key in ("name", "id"):
        value = document.get(key)
        if isinstance(value, str) and value != name:
            raise CodeError(
                ErrorBody(
                    code="provider.name_invalid",
                    params={"name": value},
                    technical=f"provider {key} in body does not match path {name}",
                )
            )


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

    @router.get(
        "/providers/{name}",
        response_model=DocumentEnvelope,
        response_model_exclude_defaults=True,
    )
    async def read_provider(name: str) -> DocumentEnvelope:
        def action() -> DocumentEnvelope:
            library = service.current_library()
            try:
                document = library.read_document("provider", name)
            except CodeError as error:
                if error.body.code == "file.not_found":
                    raise _provider_not_found(name) from error
                raise
            return envelope_of(document)

        return await asyncio.to_thread(_call, action)

    @router.put(
        "/providers/{name}",
        response_model=DocumentEnvelope,
        response_model_exclude_defaults=True,
    )
    async def write_provider(name: str, request: ProviderPutRequest) -> DocumentEnvelope:
        def action() -> DocumentEnvelope:
            _check_body_name(name, request.document)
            library = service.current_library()
            saved = library.write_document("provider", name, request.document, request.base_hash)
            return envelope_of(saved)

        return await asyncio.to_thread(_call, action)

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

    @router.post("/providers/{name}/models/fetch", response_model=ProviderModelsFetched)
    async def fetch_models(name: str, request: ProviderModelsFetchRequest) -> ProviderModelsFetched:
        """Список моделей с сервера провайдера — запросом из песочницы (FR-PRV-03, T-3.8.6)."""
        raise ApiError(503, "system.no_sbx", technical="T-3.8.6 model fetch is not implemented yet")

    return router


__all__ = [
    "STATUS_BY_CODE",
    "ProviderModelsFetchRequest",
    "ProviderPutRequest",
    "ProviderSwitchRequest",
    "build_providers_router",
    "translate_error",
]
