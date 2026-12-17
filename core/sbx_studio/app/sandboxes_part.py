"""Сборка части «Песочницы»: чтение списка, карточки и портов, действия, порты,
внешний терминал, файлы песочницы и журнал агента.

Корень композиции вызывает ``build_sandboxes_part(client, engine=…, settings=…)``
и подключает роутер с префиксом версии. Без клиента ``sbx`` (демо без записей)
роутер остаётся на месте и отвечает 503 с кодом ``system.no_sbx``.
Терминал (``build_sandbox_terminal_router``) открывает внешнее окно с сеансом
песочницы; файлы и журнал агента (``build_sandbox_files_router``) — просмотр
папок и хвост журнала сервера агента.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.sandbox_actions import build_sandbox_actions_router
from sbx_studio.api.sandbox_files import build_sandbox_files_router
from sbx_studio.api.sandbox_terminal import build_sandbox_terminal_router
from sbx_studio.api.sandboxes import build_sandboxes_router
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.store.settings import SettingsStore


@dataclass
class SandboxesPart:
    """Часть «Песочницы»: служба действий и роутер для каркаса API."""

    service: SandboxService
    router: APIRouter


def build_sandboxes_part(
    client: SbxApi | None,
    *,
    engine: OperationEngine,
    settings: SettingsStore,
) -> SandboxesPart:
    """Собирает роутер песочниц и службу действий поверх адаптера ``sbx``."""
    service = SandboxService(client, engine, settings)
    router = APIRouter()
    router.include_router(build_sandboxes_router(client, service))
    router.include_router(build_sandbox_actions_router(service))
    router.include_router(build_sandbox_terminal_router(service))
    router.include_router(build_sandbox_files_router(service))
    return SandboxesPart(service=service, router=router)


__all__ = ["SandboxesPart", "build_sandboxes_part"]
