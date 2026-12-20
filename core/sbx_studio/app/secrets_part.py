"""Сборка части «Ключи»: службы операций и маршруты (FR-SEC-01/02/04/05).

Интерактивное удаление использует псевдотерминал настоящего клиента; для
подменённых клиентов и демо источник можно передать готовым (в тестах) —
без него удаление отвечает ``secret.remove_unsupported``. Проверка ключа
(``secret.check``, T-3.8.1) читает провайдеров текущей библиотеки — службе
нужна ``LibraryService``.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.secrets import build_secrets_router
from sbx_studio.environment.key_check import KeyCheckService
from sbx_studio.environment.operations import SecretService
from sbx_studio.environment.secret_removal import (
    SbxSecretRemoveSource,
    SecretRemoveSource,
)
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.client import SbxApi, SbxClient


@dataclass
class SecretsPart:
    """Службы ключей и их маршруты."""

    service: SecretService
    key_check: KeyCheckService
    router: APIRouter


def build_secrets_part(
    client: SbxApi | None,
    *,
    engine: OperationEngine,
    library: LibraryService,
    removal_source: SecretRemoveSource | None = None,
) -> SecretsPart:
    """Собирает службы ключей и роутер поверх адаптера ``sbx``."""
    source = removal_source
    if source is None and isinstance(client, SbxClient):
        source = SbxSecretRemoveSource(executable=client.prefix())
    service = SecretService(client=client, engine=engine, removal_source=source)
    key_check = KeyCheckService(client=client, engine=engine, library=library)
    return SecretsPart(
        service=service,
        key_check=key_check,
        router=build_secrets_router(client, service, key_check=key_check),
    )


__all__ = ["SecretsPart", "build_secrets_part"]
