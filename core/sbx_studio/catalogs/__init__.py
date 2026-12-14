"""Каталоги агентов и инструментов: описания и рецепты (4.5.3, 10.7.6).

Точка входа для других модулей: `load_catalogs()` и модели из
`sbx_studio.catalogs.models` (их читает рендер).
"""

from sbx_studio.catalogs.loader import load_catalogs
from sbx_studio.catalogs.models import AgentRecord, Catalog, ToolRecord

__all__ = [
    "AgentRecord",
    "Catalog",
    "ToolRecord",
    "load_catalogs",
]
