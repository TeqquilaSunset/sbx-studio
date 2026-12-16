"""Маршруты ключей: список, создание/обновление и удаление (FR-SEC-01/02/04).

Тонкий слой: чтение списка уходит в поток, меняющие действия подаются
операциями ``secret.set`` и ``secret.remove`` (202). Значение ключа приходит
отдельным полем тела запроса и живёт только в памяти обработчика — в ответах
операций и журналах его нет. Без клиента ``sbx`` маршруты отвечают 503
``system.no_sbx``.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, Query
from pydantic import Field

from sbx_studio.api.errors import ApiError
from sbx_studio.environment.operations import SecretService
from sbx_studio.ops.models import Operation
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SecretsList
from sbx_studio.shared.models import CamelModel


class ServiceSecretView(CamelModel):
    """Сервисный или реестровый ключ: область, вид, имя и маска значения."""

    scope: str
    type: str
    name: str
    masked_value: str


class CustomSecretView(CamelModel):
    """Пользовательский ключ: хосты, переменная, заглушка, маска и заголовок."""

    scope: str
    targets: list[str]
    env: str
    placeholder: str
    masked_value: str
    header_binding: str | None = None


class SecretsView(CamelModel):
    """Список ключей в форме API (FR-SEC-01)."""

    service: list[ServiceSecretView]
    custom: list[CustomSecretView]
    shadowed_services: list[str]
    env_only_count: int


class SecretSetRequest(CamelModel):
    """Тело POST /secrets: параметры пользовательского ключа и отдельное значение."""

    hosts: list[str]
    env: str
    headers: list[str] = Field(default_factory=list)
    sandbox: str | None = None
    placeholder: str | None = None
    value: str


class SecretRemoveRequest(CamelModel):
    """Тело POST /secrets/remove: чем найти удаляемый пользовательский ключ."""

    env: str | None = None
    placeholder: str | None = None
    sandbox: str | None = None


def _require_client(client: SbxApi | None) -> SbxApi:
    if client is None:
        raise ApiError(503, "system.no_sbx", technical="sbx client is unavailable")
    return client


def secrets_view(listing: SecretsList) -> SecretsView:
    """Модель адаптера → модель API; маска значения — та, что печатает CLI."""
    return SecretsView(
        service=[
            ServiceSecretView(
                scope=item.scope,
                type=item.type,
                name=item.name,
                masked_value=item.secret,
            )
            for item in listing.secrets
        ],
        custom=[
            CustomSecretView(
                scope=item.scope,
                targets=list(item.targets),
                env=item.env,
                placeholder=item.placeholder,
                masked_value=item.value,
                header_binding=item.header_binding,
            )
            for item in listing.custom_secrets
        ],
        shadowed_services=list(listing.shadowed_services),
        env_only_count=listing.env_only_count,
    )


def build_secrets_router(client: SbxApi | None, service: SecretService) -> APIRouter:
    """Роутер ключей; версию префиксом добавляет корень композиции."""
    router = APIRouter()

    @router.get("/secrets", response_model=SecretsView)
    async def list_secrets(sandbox: str | None = Query(default=None)) -> SecretsView:
        api = _require_client(client)
        listing = await asyncio.to_thread(api.list_secrets, sandbox or None)
        return secrets_view(listing)

    @router.post("/secrets", status_code=202, response_model=Operation)
    async def set_secret(request: SecretSetRequest) -> Operation:
        _require_client(client)
        return service.submit_set(
            hosts=request.hosts,
            env=request.env,
            value=request.value,
            headers=request.headers,
            sandbox=request.sandbox or None,
            placeholder=request.placeholder or None,
        )

    @router.post("/secrets/remove", status_code=202, response_model=Operation)
    async def remove_secret(request: SecretRemoveRequest) -> Operation:
        _require_client(client)
        return service.submit_remove(
            env=request.env or None,
            placeholder=request.placeholder or None,
            sandbox=request.sandbox or None,
        )

    return router


__all__ = [
    "CustomSecretView",
    "SecretRemoveRequest",
    "SecretSetRequest",
    "SecretsView",
    "ServiceSecretView",
    "build_secrets_router",
    "secrets_view",
]
