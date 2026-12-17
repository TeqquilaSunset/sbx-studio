"""Сборка части «Навыки агентов»: служба и маршруты (T-3.7.1/2, FR-SKL-01…05).

Корень композиции вызывает ``build_skills_part(client, engine=…)`` и подключает
роутер с префиксом версии. Без клиента ``sbx`` маршруты отвечают 503
``system.no_sbx``.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.skills import build_skills_router
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.client import SbxApi
from sbx_studio.skills.service import SkillsService


@dataclass
class SkillsPart:
    """Часть «Навыки»: служба навыков и её маршруты."""

    service: SkillsService
    router: APIRouter


def build_skills_part(client: SbxApi | None, *, engine: OperationEngine) -> SkillsPart:
    """Собирает службу навыков и роутер поверх адаптера ``sbx``."""
    service = SkillsService(client, engine)
    return SkillsPart(service=service, router=build_skills_router(service))


__all__ = ["SkillsPart", "build_skills_part"]
