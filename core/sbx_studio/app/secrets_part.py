"""Сборка части «Ключи»: служба операций и маршруты (FR-SEC-01/02/04).

Интерактивное удаление использует псевдотерминал настоящего клиента; для
подменённых клиентов и демо источник можно передать готовым (в тестах) —
без него удаление отвечает ``secret.remove_unsupported``.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.secrets import build_secrets_router
from sbx_studio.environment.operations import SecretService
from sbx_studio.environment.secret_removal import (
    SbxSecretRemoveSource,
    SecretRemoveSource,
)
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.client import SbxApi, SbxClient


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
) -> SecretsPart:
    """Собирает службу ключей и роутер поверх адаптера ``sbx``."""
    source = removal_source
    if source is None and isinstance(client, SbxClient):
        source = SbxSecretRemoveSource(executable=client.prefix())
    service = SecretService(client=client, engine=engine, removal_source=source)
    return SecretsPart(
        service=service,
        router=build_secrets_router(client, service),
    )


__all__ = ["SecretsPart", "build_secrets_part"]
