"""Хук сборки: демо-данные попадают в колесо при любой точке входа (10.12).

Демо-данные лежат в репозитории вне пакета — `fixtures/` в корне, их читают
тесты, утилиты и спека PyInstaller. В колесо они включены принудительно
(`force-include` в `pyproject.toml`, путь `../fixtures/…`).

При сборке из рабочего дерева путь разрешается. При сборке колеса из sdist
(`uv build` без `--wheel`, установка по архиву) корнем становится распакованный
архив: в нём демо-данные лежат уже внутри (`fixtures/…`, их кладёт туда цель
sdist), а внешнего каталога нет. Хук заменяет недоступный внешний путь на
внутренний; когда внешний на месте, конфигурация не меняется.
"""

from __future__ import annotations

import os
from typing import Any

from hatchling.builders.hooks.plugin.interface import BuildHookInterface

OUTSIDE_PREFIX = "../"


class CustomBuildHook(BuildHookInterface):
    PLUGIN_NAME = "custom"

    def initialize(self, version: str, build_data: dict[str, Any]) -> None:
        config = self.build_config
        if "force-include" not in config.target_config:
            return
        redirected = redirect_outside_sources(self.root, config.target_config["force-include"])
        if redirected == config.target_config["force-include"]:
            return
        config.target_config["force-include"] = redirected
        # Соответствие «источник → путь в дистрибутиве» кешируется при первом
        # чтении; после правки оно пересчитывается.
        config.__dict__.pop("force_include", None)


def redirect_outside_sources(root: str, force_include: dict[str, str]) -> dict[str, str]:
    """Заменяет ключи `../…` на путь внутри корня, если внешнего нет, а внутренний есть.

    Ключи, у которых внешний путь существует (рабочее дерево) или внутреннего
    нет (ошибка конфигурации — её предъявит сам hatchling), не трогает.
    """
    redirected = {}
    for source, distribution_path in force_include.items():
        inside = source.removeprefix(OUTSIDE_PREFIX)
        if inside != source and not _exists(root, source) and _exists(root, inside):
            source = inside
        redirected[source] = distribution_path
    return redirected


def _exists(root: str, relative_path: str) -> bool:
    return os.path.exists(os.path.join(root, relative_path))
