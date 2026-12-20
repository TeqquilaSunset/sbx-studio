"""Служба провайдеров: список библиотеки и активный провайдер песочницы (FR-PRV-01/04).

``views()`` собирает описания ``providers/*.yaml`` текущей библиотеки с
использованием образами и наличием ключа в ``sbx secret ls`` (без клиента
ключ неизвестен - ``keyPresent: null``). Ключ считается заданным и когда
хост привязки провайдера - хост встроенного сервиса из каталога и для этого
сервиса записан сервисный ключ (T-3.8.3). ``sandbox_provider()`` читает
конфигурацию агента из работающей песочницы, не поднимая остановленную, и
сопоставляет образ песочницы с шаблоном и образом библиотеки.
"""

from __future__ import annotations

import json
from typing import Any, cast

from sbx_studio.library.models import Image, Provider
from sbx_studio.library.service import Library, LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import Operation
from sbx_studio.providers.model_fetch import fetch_provider_models
from sbx_studio.providers.models import (
    ProviderModelsFetched,
    ProviderModelView,
    ProviderView,
    SandboxProvider,
)
from sbx_studio.sandboxes.image import library_images, matching_library_images
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxInfo, SecretsList, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.sbx.service_catalog import find_service_by_host
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

_NOT_FOUND_DETAIL = "cli.sandbox_not_found.cause"


def provider_secret_env(model: Provider) -> str | None:
    """Имя переменной ключа провайдера; пустое - ключ не требуется."""
    secret = model.auth.secret
    if secret is None or not secret.env:
        return None
    return secret.env


def provider_models(bound: Library) -> list[tuple[str, Provider]]:
    """Все разобранные провайдеры библиотеки в порядке имён файлов."""
    providers: list[tuple[str, Provider]] = []
    for summary in bound.list_documents("provider"):
        try:
            document = bound.read_document("provider", summary.id, check_changes=False)
        except CodeError:
            continue
        providers.append((summary.id, cast(Provider, document.model)))
    return providers


def parse_agent_config(text: str) -> tuple[str | None, bool]:
    """Провайдер из конфигурации OpenCode: ``(имя, configBroken)``.

    Неразобранный JSON или не объект - ``(None, True)``; валидный объект без
    провайдера - ``(None, False)``.
    """
    try:
        data: Any = json.loads(text)
    except (TypeError, ValueError):
        return None, True
    if not isinstance(data, dict):
        return None, True
    providers = data.get("provider")
    if isinstance(providers, dict):
        names = [name for name in providers if isinstance(name, str) and name]
        if names:
            return names[0], False
    model = data.get("model")
    if isinstance(model, str) and "/" in model:
        name = model.split("/", 1)[0].strip()
        if name:
            return name, False
    return None, False


def provider_key_present(model: Provider, secrets: SecretsList | None) -> bool | None:
    """Есть ли ключ у провайдера: переменная или сервисный ключ на хосте привязки.

    ``None`` — список ключей не прочитан (нет клиента ``sbx`` или команда
    не выполнилась). Ключ задан, когда переменная ``auth.secret.env`` есть
    среди пользовательских ключей **или** хост ``auth.secret.host`` — хост
    встроенного сервиса из каталога и для этого сервиса записан ключ
    (``secrets[]`` с ``type: service``; список читается без песочницы —
    глобальная область).
    """
    if secrets is None:
        return None
    env = provider_secret_env(model)
    if env is not None and env in {item.env for item in secrets.custom_secrets if item.env}:
        return True
    secret = model.auth.secret
    host = secret.host if secret is not None else None
    if host is not None:
        service = find_service_by_host(host)
        if service is not None and any(
            item.type == "service" and item.name == service.name for item in secrets.secrets
        ):
            return True
    return False


def _is_sandbox_not_found(error: SbxError) -> bool:
    if error.body.code in ("sandbox.not_found", "sbx.demo_no_record"):
        return True
    if any(detail.code == _NOT_FOUND_DETAIL for detail in error.body.details):
        return True
    lowered = error.raw.lower()
    return "sandbox" in lowered and "not found" in lowered


def _sandbox_not_found(name: str, error: SbxError) -> CodeError:
    body = error.body
    return CodeError(
        ErrorBody(
            code="sandbox.not_found",
            params={"name": name},
            technical=body.technical or f"sandbox {name} not found",
            details=list(body.details),
            hints=list(body.hints),
            output=body.output,
        )
    )


class ProviderService:
    """Список провайдеров библиотеки, состояние песочницы и операция смены."""

    def __init__(
        self,
        engine: OperationEngine,
        library: LibraryService,
        client: SbxApi | None,
        *,
        demo: bool = False,
    ) -> None:
        self._engine = engine
        self._library = library
        self._client = client
        # Демо-режим ядра (10.12): чтение моделей отвечает без CLI.
        self._demo = demo

    @property
    def engine(self) -> OperationEngine:
        return self._engine

    @property
    def library(self) -> LibraryService:
        return self._library

    @property
    def client(self) -> SbxApi | None:
        return self._client

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def current_library(self) -> Library:
        return self._library.current()

    def find_provider(self, name: str) -> tuple[Library, Provider]:
        """Провайдер библиотеки по имени; нет - ``provider.not_found``."""
        bound = self.current_library()
        for provider_name, model in provider_models(bound):
            if provider_name == name:
                return bound, model
        raise CodeError(
            ErrorBody(
                code="provider.not_found",
                params={"value": name},
                technical=f"provider {name} not found in library",
            )
        )

    def sandbox_image(self, info: SandboxInfo, templates: list[TemplateImage]) -> Image | None:
        """Образ библиотеки, из которого собран шаблон песочницы."""
        try:
            bound = self.current_library()
        except CodeError:
            return None
        matches = matching_library_images(info, templates, library_images(bound))
        return matches[0][1] if matches else None

    def views(self) -> list[ProviderView]:
        """Список провайдеров текущей библиотеки с наличием ключей."""
        bound = self.current_library()
        providers = provider_models(bound)
        images = library_images(bound)
        secrets = self._secrets()
        result: list[ProviderView] = []
        for name, model in providers:
            env = provider_secret_env(model)
            result.append(
                ProviderView(
                    name=name,
                    title=model.title,
                    endpoint=model.endpoint,
                    local=model.local,
                    secret_env=env,
                    key_present=provider_key_present(model, secrets),
                    default_model=model.default_model,
                    models=[
                        ProviderModelView(
                            id=item.id,
                            title=item.title,
                            context=item.context,
                            output=item.output,
                        )
                        for item in model.models
                    ],
                    images=sorted(
                        image_name for image_name, image in images if image.provider == name
                    ),
                    certificates=list(model.certificates),
                )
            )
        return result

    def sandbox_provider(self, sandbox: str) -> SandboxProvider:
        """Активный провайдер песочницы; остановленная песочница не поднимается."""
        client = self.require_client()
        try:
            info = client.inspect(sandbox)
        except SbxError as error:
            if _is_sandbox_not_found(error):
                raise _sandbox_not_found(sandbox, error) from error
            raise
        try:
            bound = self.current_library()
        except CodeError:
            bound = None
        providers = provider_models(bound) if bound is not None else []
        candidates = [name for name, _model in providers]
        images = library_images(bound) if bound is not None else []
        try:
            templates = client.list_all_templates()
        except SbxError:
            templates = []
        matches = matching_library_images(info, templates, images)
        image_provider: str | None = None
        for _name, image in matches:
            if image.provider:
                image_provider = image.provider
                break
        if matches:
            agent_supported = matches[0][1].agent.kind == "opencode"
        else:
            agent_supported = info.agent == "opencode"
        current: str | None = None
        config_broken = False
        if info.state == "running":
            try:
                text = client.read_agent_config(sandbox)
            except SbxError:
                text = None
            if text is not None:
                current, config_broken = parse_agent_config(text)
        provider_map = dict(providers)
        active_name = current if current is not None else image_provider
        key_env: str | None = None
        if active_name is not None and active_name in provider_map:
            key_env = provider_secret_env(provider_map[active_name])
        return SandboxProvider(
            current=current,
            image=image_provider,
            key_env=key_env,
            candidates=candidates,
            agent_supported=agent_supported,
            config_broken=config_broken,
        )

    def fetch_models(self, name: str, sandbox: str) -> ProviderModelsFetched:
        """Список моделей с сервера провайдера запросом из песочницы (FR-PRV-03, T-3.8.6).

        Блокирующий вызов CLI: маршрут обязан идти через ``asyncio.to_thread``.
        Существующие записи провайдера не затираются — они возвращаются в
        ``existing``; разбор форматов и демо-режим — в ``providers.model_fetch``.
        """
        return fetch_provider_models(
            client=self.require_client(),
            find_provider=self.find_provider,
            name=name,
            sandbox=sandbox,
            demo=self._demo,
        )

    def submit_switch(self, sandbox: str, name: str | None) -> Operation:
        """Подать операцию ``provider.switch`` (объект - песочница)."""
        self.require_client()
        from sbx_studio.providers.operations import run_switch

        return self._engine.submit(
            lambda ctx: run_switch(ctx, self, sandbox, name),
            type="provider.switch",
            title=Localized(
                code="op.provider.switch",
                params={"name": name, "sandbox": sandbox},
            ),
            object=sandbox,
        )

    def _secrets(self) -> SecretsList | None:
        """Ответ ``secret ls --json`` (глобальная область); без клиента — ``None``."""
        if self._client is None:
            return None
        try:
            return self._client.list_secrets()
        except SbxError:
            return None


__all__ = [
    "ProviderService",
    "parse_agent_config",
    "provider_key_present",
    "provider_models",
    "provider_secret_env",
]
