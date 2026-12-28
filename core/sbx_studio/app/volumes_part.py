"""Сборка части «Тома»: служба и роутер (FR-VOL-01…03).

Корень композиции вызывает ``build_volumes_part(client, engine=…)`` и подключает
роутер с префиксом версии. Без клиента ``sbx`` роутер отвечает 503 ``system.no_sbx``.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.volumes import build_volumes_router
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.client import SbxApi
from sbx_studio.volumes.service import VolumeService


@dataclass
class VolumesPart:
    """Служба томов и её маршруты."""

    service: VolumeService
    router: APIRouter


def build_volumes_part(client: SbxApi | None, *, engine: OperationEngine) -> VolumesPart:
    """Собирает службу томов и роутер поверх адаптера ``sbx``."""
    service = VolumeService(client, engine)
    return VolumesPart(service=service, router=build_volumes_router(service))


__all__ = ["VolumesPart", "build_volumes_part"]
