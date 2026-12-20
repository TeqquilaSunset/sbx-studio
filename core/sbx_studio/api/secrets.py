"""Маршруты ключей: список, запись, удаление, источники и импорт (FR-SEC-01…08).

Тонкий слой: чтение списка уходит в поток, меняющие действия подаются
операциями ``secret.set``, ``secret.import``, ``secret.oauth`` и ``secret.check``
(202). Значение ключа приходит отдельным полем тела запроса и живёт только в
памяти обработчика — в ответах операций и журналах его нет. Без клиента ``sbx``
меняющие маршруты отвечают 503 ``system.no_sbx``; чтения каталога сервисов и
переменных окружения работают и без клиента (``stored`` — ``null``).

Статусы ошибок служб — по группам кодов ``environment/secret_sources.py``:
``SOURCE_VALIDATION_CODES`` → 400, ``SOURCE_CONFLICT_CODES`` → 409, остальные —
503 через ``api/errors.py::from_service``.

Пакет 3.8 (T-3.8.1…T-3.8.5): источники ключа в ``SecretSetRequest``, проверка
ключа запросом из песочницы (другая задача), сервисные ключи и OAuth,
обнаружение ключей в переменных окружения хоста и пакетная настройка из файла.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, Query
from pydantic import Field

from sbx_studio.api.errors import ApiError, from_service
from sbx_studio.environment.key_check import (
    CHECK_CONFLICT_CODES,
    CHECK_NOT_FOUND_CODES,
    CHECK_VALIDATION_CODES,
    KeyCheckService,
)
from sbx_studio.environment.operations import SecretService
from sbx_studio.environment.secret_sources import (
    SOURCE_CONFLICT_CODES,
    SOURCE_VALIDATION_CODES,
    ImportStatus,
    SecretSourceKind,
)
from sbx_studio.ops.models import Operation
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SecretsList
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError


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
    """Тело POST /secrets: параметры пользовательского ключа, источник и значение.

    ``source`` — откуда берётся значение (FR-SEC-07, FR-SEC-08): ``value`` —
    поле ``value``; ``env`` — переменная окружения хоста ``sourceName``;
    ``command`` — команда ``sourceCommand``; ``ref`` — ссылка на хранилище
    ``sourceRef`` (1Password ``op://`` или AWS Secrets Manager) с политикой
    обновления ``sourceRefresh``. Поле ``value`` живёт только в памяти
    обработчика и в журнал, аргументы процессов и историю не попадает.
    """

    hosts: list[str] = Field(max_length=100)
    env: str
    headers: list[str] = Field(default_factory=list, max_length=16)
    sandbox: str | None = None
    placeholder: str | None = None
    source: SecretSourceKind = "value"
    value: str | None = None
    source_name: str | None = None
    source_command: str | None = None
    source_ref: str | None = None
    source_refresh: str | None = None


class SecretRemoveRequest(CamelModel):
    """Тело POST /secrets/remove: чем найти удаляемый пользовательский ключ."""

    env: str | None = None
    placeholder: str | None = None
    sandbox: str | None = None


class ServiceSecretBody(CamelModel):
    """Тело POST /secrets/service: встроенный сервис, область и источник значения.

    Источники — те же, что у пользовательского ключа; ``force`` разрешает
    заменить уже записанный ключ сервиса (иначе ``secret.service_exists``).
    """

    service: str
    sandbox: str | None = None
    source: SecretSourceKind = "value"
    value: str | None = None
    source_name: str | None = None
    source_command: str | None = None
    source_ref: str | None = None
    source_refresh: str | None = None
    force: bool = False


class ServiceOauthBody(CamelModel):
    """Тело POST /secrets/service/oauth: OAuth встроенного сервиса (только ``openai``)."""

    service: str


class EnvKeyCandidate(CamelModel):
    """Переменная окружения хоста, похожая на ключ: без значения."""

    env: str
    service: str
    providers: list[str] = Field(default_factory=list)
    stored: bool | None = None


class EnvKeyCandidates(CamelModel):
    """Найденные в окружении хоста переменные-ключи (FR-SEC-08); значений нет."""

    entries: list[EnvKeyCandidate]


class BuiltInServiceView(CamelModel):
    """Встроенный сервис `sbx`: имя, доступность OAuth и проверки ключа, записан ли ключ."""

    name: str
    oauth: bool
    checkable: bool
    stored: bool | None = None


class BuiltInServicesView(CamelModel):
    """Каталог встроенных сервисов (FR-SEC-05, FR-SEC-07); без клиента `stored` неизвестен."""

    services: list[BuiltInServiceView]


class SecretImportPreviewBody(CamelModel):
    """Тело POST /secrets/import/preview: текст файла пакетной настройки.

    Строка записи — ``ХОСТЫ ИМЯ=ЗНАЧЕНИЕ`` (хосты через запятую); пустые строки и
    комментарии с ``#`` пропускаются. Значения никуда не пишутся и в ответе нет.
    """

    content: str = Field(max_length=131072)


class SecretImportEntry(CamelModel):
    """Запись предпросмотра: какая переменная к каким хостам будет записана."""

    index: int
    line: int
    hosts: list[str]
    env: str
    status: ImportStatus
    problem: str | None = None


class SecretImportPreview(CamelModel):
    """Предпросмотр импорта без значений (FR-SEC-06)."""

    entries: list[SecretImportEntry]
    total: int
    accepted: int


class SecretImportBody(CamelModel):
    """Тело POST /secrets/import: файл и номера записей, которые пользователь подтвердил."""

    content: str = Field(max_length=131072)
    entries: list[int] = Field(max_length=500)
    stop_on_error: bool = False


class SecretImportEnvItem(CamelModel):
    """Одна переменная окружения к импорту: сервис и имя переменной."""

    service: str
    env: str


class SecretImportEnvBody(CamelModel):
    """Тело POST /secrets/import/env: выбранные переменные окружения хоста."""

    items: list[SecretImportEnvItem] = Field(min_length=1, max_length=64)
    force: bool = False


class KeyCheckBody(CamelModel):
    """Тело POST /sandboxes/{name}/key-check: что проверять — ровно одно поле.

    ``provider`` — провайдер библиотеки (адрес, заголовок и переменная из его
    описания); ``service`` — встроенный сервис ``sbx`` (адрес из каталога);
    ``env`` — пользовательский ключ по имени переменной (хосты и заголовок из
    списка ключей).
    """

    provider: str | None = None
    service: str | None = None
    env: str | None = None


def _require_client(client: SbxApi | None) -> SbxApi:
    if client is None:
        raise ApiError(503, "system.no_sbx", technical="sbx client is unavailable")
    return client


def _source_status(error: CodeError) -> ApiError:
    """Ошибка службы источников — в ответ API: 400/409 по группам кодов, иначе 503."""
    if error.body.code in SOURCE_CONFLICT_CODES:
        return ApiError(
            409,
            error.body.code,
            params=dict(error.body.params),
            technical=error.body.technical,
            details=list(error.body.details),
            hints=list(error.body.hints),
        )
    return from_service(error, validation=SOURCE_VALIDATION_CODES)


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


def build_secrets_router(
    client: SbxApi | None,
    service: SecretService,
    *,
    key_check: KeyCheckService,
) -> APIRouter:
    """Роутер ключей; версию префиксом добавляет корень композиции."""
    router = APIRouter()

    @router.get("/secrets", response_model=SecretsView)
    async def list_secrets(sandbox: str | None = Query(default=None)) -> SecretsView:
        api = _require_client(client)
        listing = await asyncio.to_thread(api.list_secrets, sandbox or None)
        return secrets_view(listing)

    @router.post("/secrets", status_code=202, response_model=Operation)
    async def set_secret(request: SecretSetRequest) -> Operation:
        """Запись пользовательского ключа операцией `secret.set` (FR-SEC-02, 07, 08)."""
        _require_client(client)
        try:
            return service.submit_set(
                hosts=request.hosts,
                env=request.env,
                value=request.value,
                headers=request.headers,
                sandbox=request.sandbox or None,
                placeholder=request.placeholder or None,
                source=request.source,
                source_name=request.source_name,
                source_command=request.source_command,
                source_ref=request.source_ref,
                source_refresh=request.source_refresh,
            )
        except CodeError as error:
            raise _source_status(error) from error

    @router.post("/secrets/remove", status_code=202, response_model=Operation)
    async def remove_secret(request: SecretRemoveRequest) -> Operation:
        _require_client(client)
        return service.submit_remove(
            env=request.env or None,
            placeholder=request.placeholder or None,
            sandbox=request.sandbox or None,
        )

    @router.post("/secrets/service", status_code=202, response_model=Operation)
    async def set_service_secret(request: ServiceSecretBody) -> Operation:
        """Сервисный ключ встроенного сервиса операцией `secret.set` (FR-SEC-07)."""
        _require_client(client)
        try:
            return await service.submit_service_set(
                service=request.service,
                sandbox=request.sandbox or None,
                force=request.force,
                value=request.value,
                source=request.source,
                source_name=request.source_name,
                source_command=request.source_command,
                source_ref=request.source_ref,
                source_refresh=request.source_refresh,
            )
        except CodeError as error:
            raise _source_status(error) from error

    @router.post("/secrets/service/oauth", status_code=202, response_model=Operation)
    async def start_service_oauth(request: ServiceOauthBody) -> Operation:
        """OAuth в псевдотерминале операцией `secret.oauth` (FR-SEC-07)."""
        _require_client(client)
        try:
            return service.submit_oauth(service=request.service)
        except CodeError as error:
            raise _source_status(error) from error

    @router.get("/secrets/services", response_model=BuiltInServicesView)
    async def list_services() -> BuiltInServicesView:
        """Каталог встроенных сервисов `sbx` для формы ключа (FR-SEC-05, FR-SEC-07)."""
        catalog = await asyncio.to_thread(service.services_catalog)
        return BuiltInServicesView(
            services=[
                BuiltInServiceView(name=name, oauth=oauth, checkable=checkable, stored=stored_flag)
                for name, oauth, checkable, stored_flag in catalog
            ]
        )

    @router.get("/secrets/env-candidates", response_model=EnvKeyCandidates)
    async def list_env_candidates() -> EnvKeyCandidates:
        """Переменные окружения хоста, похожие на ключи; без значений (FR-SEC-08)."""
        found = await asyncio.to_thread(service.env_candidates)
        return EnvKeyCandidates(
            entries=[
                EnvKeyCandidate(
                    env=item.env,
                    service=item.service,
                    providers=list(item.providers),
                    stored=item.stored,
                )
                for item in found
            ]
        )

    @router.post("/secrets/import/preview", response_model=SecretImportPreview)
    async def preview_import(request: SecretImportPreviewBody) -> SecretImportPreview:
        """Предпросмотр пакетной настройки: переменная → хосты, без значений (FR-SEC-06)."""
        _require_client(client)
        try:
            found = await service.preview_import(request.content)
        except CodeError as error:
            raise _source_status(error) from error
        return SecretImportPreview(
            entries=[
                SecretImportEntry(
                    index=entry.index,
                    line=entry.line,
                    hosts=list(entry.hosts),
                    env=entry.env,
                    status=entry.status,
                    problem=entry.problem,
                )
                for entry in found.entries
            ],
            total=found.total,
            accepted=found.accepted,
        )

    @router.post("/secrets/import", status_code=202, response_model=Operation)
    async def import_from_file(request: SecretImportBody) -> Operation:
        """Пакетная настройка операцией `secret.import` (FR-SEC-06)."""
        _require_client(client)
        try:
            return await service.submit_import_file(
                content=request.content,
                entries=request.entries,
                stop_on_error=request.stop_on_error,
            )
        except CodeError as error:
            raise _source_status(error) from error

    @router.post("/secrets/import/env", status_code=202, response_model=Operation)
    async def import_from_env(request: SecretImportEnvBody) -> Operation:
        """Импорт выбранных переменных окружения операцией `secret.import` (FR-SEC-08)."""
        _require_client(client)
        try:
            return await service.submit_import_env(
                items=[(item.service, item.env) for item in request.items],
                force=request.force,
            )
        except CodeError as error:
            raise _source_status(error) from error

    @router.post("/sandboxes/{sandbox}/key-check", status_code=202, response_model=Operation)
    async def check_key(sandbox: str, request: KeyCheckBody) -> Operation:
        """Проверка ключа запросом из работающей песочницы операцией `secret.check` (FR-SEC-05)."""
        _require_client(client)
        try:
            # Поиск цели и чтение состояния песочницы идут в потоке: это вызовы CLI.
            target = await asyncio.to_thread(
                key_check.resolve_target,
                sandbox,
                provider=request.provider,
                service=request.service,
                env=request.env,
            )
            return key_check.submit_check(sandbox, target)
        except CodeError as error:
            raise from_service(
                error,
                validation=CHECK_VALIDATION_CODES,
                not_found=CHECK_NOT_FOUND_CODES,
                conflict=CHECK_CONFLICT_CODES,
            ) from error

    return router


__all__ = [
    "BuiltInServiceView",
    "BuiltInServicesView",
    "CustomSecretView",
    "EnvKeyCandidate",
    "EnvKeyCandidates",
    "KeyCheckBody",
    "SecretImportBody",
    "SecretImportEntry",
    "SecretImportEnvBody",
    "SecretImportEnvItem",
    "SecretImportPreview",
    "SecretImportPreviewBody",
    "SecretRemoveRequest",
    "SecretSetRequest",
    "SecretsView",
    "ServiceOauthBody",
    "ServiceSecretBody",
    "ServiceSecretView",
    "build_secrets_router",
    "secrets_view",
]
