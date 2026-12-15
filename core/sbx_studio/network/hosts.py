"""Эффективный список разрешённых хостов образа (FR-NET-01).

Хосты собираются тем же сборщиком, что и ``allow`` в kit.yaml
(``render.render.collect_allow_host_sources``): группа, отдельная запись,
доступ к службе хоста и домены рецептов инструментов/агента (они тоже
попадают в kit.yaml — без них список разошёлся бы с рендером по числу строк).
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Literal, cast

from sbx_studio.catalogs import load_catalogs
from sbx_studio.catalogs.models import Catalog
from sbx_studio.library.models import Image
from sbx_studio.render.ports import GroupSource, ProviderSource
from sbx_studio.render.render import collect_allow_host_sources
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody

HostSource = Literal["group", "allow", "hostService"]


class HostEntry(CamelModel):
    """Строка списка разрешённых хостов: хост, вид источника и ссылка на него."""

    host: str
    source: HostSource
    ref: str


def effective_hosts(
    image: Image,
    groups: Sequence[GroupSource],
    *,
    provider: ProviderSource | None = None,
    catalog: Catalog | None = None,
) -> list[HostEntry]:
    """Хосты, которые рендер разрешит образу; ``len`` равен ``allow`` в kit.yaml."""
    records = catalog if catalog is not None else load_catalogs()
    recipe = _recipe_sources(image, records)
    sources = collect_allow_host_sources(
        image=image, groups=groups, provider=provider, recipe=recipe
    )
    return [
        HostEntry(
            host=item.host,
            source=cast(HostSource, item.source),
            ref=item.ref,
        )
        for item in sources
    ]


def _recipe_sources(image: Image, catalog: Catalog) -> list[tuple[str, str]]:
    """Домены рецептов агента и инструментов в порядке слоёв образа."""
    sources: list[tuple[str, str]] = []
    agent = catalog.agents.get(image.agent.kind)
    if agent is None:
        raise CodeError(
            ErrorBody(
                code="render.agent_unknown",
                params={"agent": image.agent.kind},
                technical=f"agent {image.agent.kind} is not in the catalog",
            )
        )
    for domain in agent.recipe.network.domains:
        sources.append((domain, f"agent:{agent.id}"))
    for entry in image.tools:
        tool_name = _tool_name(entry)
        record = catalog.tools.get(tool_name)
        if record is None:
            raise CodeError(
                ErrorBody(
                    code="render.tool_unknown",
                    params={"tool": tool_name},
                    technical=f"tool {tool_name} is not in the catalog",
                )
            )
        for domain in record.recipe.network.domains:
            sources.append((domain, f"tool:{record.id}"))
    return sources


def _tool_name(entry: object) -> str:
    if isinstance(entry, str):
        return entry
    if isinstance(entry, dict) and len(entry) == 1:
        return str(next(iter(entry)))
    raise CodeError(
        ErrorBody(
            code="render.tool_entry_invalid",
            technical="tool entry must be a name or a single-key mapping",
        )
    )


__all__ = ["HostEntry", "HostSource", "effective_hosts"]
