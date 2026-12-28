"""Сборка части «Каталог»: статический каталог движка для интерфейса.

Записи каталога (`sbx_studio.catalogs`) несут рецепты установки — наружу они
не отдаются; маршрут получает описание для формы: название, пояснение, схему
параметров, вид версии и список выпусков. Выпуски показываются только там, где
интерфейс выбирает версию (таблица выпусков и живые метаданные); у `fixed`
версия закреплена в каталоге и выбора в форме нет.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.catalog import (
    AgentEntry,
    Catalog,
    ReleaseEntry,
    ToolEntry,
    build_catalog_router,
)
from sbx_studio.catalogs import AgentRecord, ToolRecord, load_catalogs
from sbx_studio.catalogs.models import VersionKind
from sbx_studio.render.versions import version_param_name

_CHOOSABLE_KINDS = frozenset({VersionKind.RELEASE_TABLE, VersionKind.METADATA})


@dataclass
class CatalogPart:
    """Часть «Каталог»: роутер для каркаса API."""

    router: APIRouter


def build_catalog_part() -> CatalogPart:
    """Собирает статический каталог и роутер; сеть не нужна и в демо та же запись."""
    data = load_catalogs()
    catalog = Catalog(
        agents=[_agent_entry(record) for record in data.agents.values()],
        tools=[_tool_entry(record) for record in data.tools.values()],
    )
    return CatalogPart(router=build_catalog_router(lambda: catalog))


def _release_entries(record: AgentRecord | ToolRecord) -> list[ReleaseEntry]:
    if record.version_kind not in _CHOOSABLE_KINDS:
        return []
    return [
        ReleaseEntry(
            version=release.version,
            released_at=release.released_at,
            default=release.default,
        )
        for release in record.releases
    ]


def _agent_entry(record: AgentRecord) -> AgentEntry:
    return AgentEntry(
        id=record.id,
        title=record.title,
        summary=record.summary,
        title_en=record.title_en,
        summary_en=record.summary_en,
        version_kind=record.version_kind,
        server_port=record.server_port,
        releases=_release_entries(record),
    )


def _tool_entry(record: ToolRecord) -> ToolEntry:
    return ToolEntry(
        id=record.id,
        title=record.title,
        summary=record.summary,
        title_en=record.title_en,
        summary_en=record.summary_en,
        version_kind=record.version_kind,
        version_param=version_param_name(record),
        params_schema=dict(record.params_schema),
        default_params=dict(record.default_params),
        releases=_release_entries(record),
    )


__all__ = ["CatalogPart", "build_catalog_part"]
