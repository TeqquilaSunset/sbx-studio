"""Сборка части «Песочницы»: роутер чтения списка, карточки и портов.

Корень композиции вызывает ``build_sandboxes_part(client)`` и подключает
роутер с префиксом версии. Без клиента ``sbx`` (демо без записей) роутер
остаётся на месте и отвечает 503 с кодом ``system.no_sbx``.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.sandboxes import build_sandboxes_router
from sbx_studio.sbx.client import SbxApi


@dataclass
class SandboxesPart:
    """Часть «Песочницы»: роутер для каркаса API."""

    router: APIRouter


def build_sandboxes_part(client: SbxApi | None) -> SandboxesPart:
    """Собирает роутер песочниц поверх адаптера ``sbx`` (только чтение)."""
    return SandboxesPart(router=build_sandboxes_router(client))


__all__ = ["SandboxesPart", "build_sandboxes_part"]
