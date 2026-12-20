"""Сборка части «Ключи»: служба операций и маршруты (FR-SEC-01…08).

Интерактивное удаление и OAuth используют псевдотерминал настоящего клиента;
для подменённых клиентов и демо источник можно передать готовым (в тестах).
Демо-режим получает ``DemoOauthSource``: операция ``secret.oauth`` отказывает
``sbx.demo_no_record``, как и меняющие команды ключей (без настоящего ``sbx``
процессы не запускаются). Окружение процесса ядра (FR-SEC-08) служба читает
сама; индекс «переменная → провайдеры» собирается из текущей библиотеки.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.secrets import build_secrets_router
from sbx_studio.environment.operations import SecretService
from sbx_studio.environment.secret_oauth import DemoOauthSource, OauthSource, SbxServiceOauthSource
from sbx_studio.environment.secret_removal import (
    SbxSecretRemoveSource,
    SecretRemoveSource,
)
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.providers.service import provider_models, provider_secret_env
from sbx_studio.sbx.client import SbxApi, SbxClient


def provider_env_index(library: LibraryService) -> Callable[[], dict[str, list[str]]]:
    """Индекс «имя переменной ключа → провайдеры библиотеки» для FR-SEC-08.

    Считается на каждый запрос: состав библиотеки меняется во время работы
    ядра. Без текущей библиотеки (онбординг) индекс пуст.
    """

    def index() -> dict[str, list[str]]:
        try:
            bound = library.current()
        except Exception:
            # Библиотека ещё не выбрана (онбординг): провайдеров нет.
            return {}
        result: dict[str, list[str]] = {}
        for name, model in provider_models(bound):
            env = provider_secret_env(model)
            if env:
                result.setdefault(env, []).append(name)
        return result

    return index


@dataclass
class SecretsPart:
    """Служба ключей и её маршруты."""

    service: SecretService
    router: APIRouter


def build_secrets_part(
    client: SbxApi | None,
    *,
    engine: OperationEngine,
    removal_source: SecretRemoveSource | None = None,
    oauth_source: OauthSource | None = None,
    library: LibraryService | None = None,
    environ: Mapping[str, str] | None = None,
) -> SecretsPart:
    """Собирает службу ключей и роутер поверх адаптера ``sbx``."""
    source = removal_source
    if source is None and isinstance(client, SbxClient):
        source = SbxSecretRemoveSource(executable=client.prefix())
    if oauth_source is not None:
        oauth: OauthSource | None = oauth_source
    elif isinstance(client, SbxClient):
        oauth = SbxServiceOauthSource(executable=client.prefix())
    elif client is not None:
        # Подделка (демо-режим): настоящий процесс не запускается.
        oauth = DemoOauthSource()
    else:
        oauth = None
    service = SecretService(
        client=client,
        engine=engine,
        removal_source=source,
        oauth_source=oauth,
        environ=environ,
        provider_envs=provider_env_index(library) if library is not None else None,
    )
    return SecretsPart(
        service=service,
        router=build_secrets_router(client, service),
    )


__all__ = ["SecretsPart", "build_secrets_part"]
