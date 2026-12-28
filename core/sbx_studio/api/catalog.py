"""Маршрут каталога агентов и инструментов движка (FR-IMG-04, 5.2.8).

Бизнес-логики нет: роутер отдаёт собранный корнем композиции ответ — каталог
статичен, загрузка и преобразование записей живут в `app/catalog_part.py`.
Роутер собирается без префикса; приложение монтирует его под `/api/v1`.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import date

from fastapi import APIRouter
from pydantic import JsonValue

from sbx_studio.catalogs.models import VersionKind
from sbx_studio.shared.models import CamelModel


class ReleaseEntry(CamelModel):
    """Выпуск в списке выбора интерфейса."""

    version: str
    released_at: date | None = None
    default: bool = False


class AgentEntry(CamelModel):
    """Агент каталога для мастера и редактора образа.

    `titleEn` и `summaryEn` — английские тексты для английского интерфейса;
    у сторонней записи без перевода — `null`, тогда показывается русский текст.
    """

    id: str
    title: str
    summary: str
    title_en: str | None = None
    summary_en: str | None = None
    version_kind: VersionKind
    server_port: int | None = None
    releases: list[ReleaseEntry]


class ToolEntry(CamelModel):
    """Инструмент каталога: описание формы, параметры и выпуски для выбора."""

    id: str
    title: str
    summary: str
    title_en: str | None = None
    summary_en: str | None = None
    version_kind: VersionKind
    version_param: str | None = None
    params_schema: dict[str, JsonValue]
    default_params: dict[str, JsonValue]
    releases: list[ReleaseEntry]


class Catalog(CamelModel):
    """Каталог движка: агенты и инструменты по порядку записей."""

    agents: list[AgentEntry]
    tools: list[ToolEntry]


def build_catalog_router(source: Callable[[], Catalog]) -> APIRouter:
    """Роутер каталога: один GET, данные отдаёт источник корня композиции."""
    router = APIRouter()

    @router.get("/catalog", response_model=Catalog)
    async def read_catalog() -> Catalog:
        return source()

    return router


__all__ = [
    "AgentEntry",
    "Catalog",
    "ReleaseEntry",
    "ToolEntry",
    "build_catalog_router",
]
