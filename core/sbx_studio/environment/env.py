"""Переменные окружения: эффективные образа и фактические в песочнице.

Эффективные переменные образа собираются тем же сборщиком слоёв, что и строки
ENV рендера (FR-ENV-03): слои агента и инструментов, затем переменные образа;
последняя запись перекрывает предыдущую. Фактические переменные песочницы
читаются ``sbx exec -- printenv``; значения, похожие на секреты, помечаются и
заменяются маской уже в ядре (FR-ENV-05) — настоящее значение отдаёт только
явный запрос показа одной переменной.
"""

from __future__ import annotations

import re

from sbx_studio.catalogs.models import Catalog
from sbx_studio.library.models import Image
from sbx_studio.library.validate import PROXY_ENV_NAMES, SBX_MANAGED_ENV_NAMES
from sbx_studio.render.render import collect_env_layers
from sbx_studio.shared.models import CamelModel

#: Имена переменных, которые ``sbx`` задаёт в песочнице сам (плюс прокси).
SBX_ENV_NAMES: frozenset[str] = PROXY_ENV_NAMES | SBX_MANAGED_ENV_NAMES

#: Части имени, указывающие на секрет (без учёта регистра).
_SECRET_NAME_PARTS: tuple[str, ...] = (
    "key",
    "token",
    "secret",
    "password",
    "passwd",
    "pwd",
    "credential",
    "auth",
)

#: Длинное значение из букв, цифр и ``-_`` с цифрами и буквами разных регистров.
_SECRET_VALUE_RE = re.compile(r"^[A-Za-z0-9_-]{20,}$")

#: Маска значения секретоподобной переменной в списке фактических переменных.
SECRET_MASK = "••••••••"


class EnvEntry(CamelModel):
    """Строка переменных: имя, значение, источник и признак секретоподобности."""

    name: str
    value: str
    source: str
    secret_like: bool = False


class SandboxEnv(CamelModel):
    """Фактические переменные песочницы (FR-ENV-05)."""

    name: str
    entries: list[EnvEntry]


class SandboxEnvValue(CamelModel):
    """Настоящее значение одной переменной песочницы, показанное по запросу (FR-ENV-05)."""

    name: str
    value: str


def image_effective_env(image: Image, catalog: Catalog) -> list[EnvEntry]:
    """Эффективные переменные образа: слои агента и инструментов, затем образ."""
    merged: dict[str, EnvEntry] = {}
    for layer in collect_env_layers(image, catalog):
        for name, value in layer.env.items():
            merged[name] = EnvEntry(name=name, value=value, source=layer.source)
    for name in sorted(image.env):
        merged[name] = EnvEntry(name=name, value=image.env[name], source="image")
    return list(merged.values())


def parse_printenv(text: str) -> list[tuple[str, str]]:
    """Разбор вывода ``printenv``: строки NAME=VALUE, значение может содержать ``=``."""
    entries: list[tuple[str, str]] = []
    for raw in text.splitlines():
        line = raw.rstrip("\r")
        if not line:
            continue
        name, separator, value = line.partition("=")
        if not separator or not name:
            continue
        entries.append((name, value))
    return entries


def sandbox_env_entry(name: str, value: str) -> EnvEntry:
    """Строка фактических переменных: источник (``sbx`` или ``sandbox``) и маска секрета.

    Значение, похожее на секрет, из ядра не отдаётся: в ``value`` — маска,
    настоящее значение получает только явный показ одной переменной (FR-ENV-05).
    """
    source = "sbx" if name.upper() in SBX_ENV_NAMES else "sandbox"
    secret_like = is_secret_like(name, value)
    return EnvEntry(
        name=name,
        value=SECRET_MASK if secret_like else value,
        source=source,
        secret_like=secret_like,
    )


def is_secret_like(name: str, value: str) -> bool:
    """Похоже ли значение на секрет: по имени переменной или по виду значения."""
    lowered = name.lower()
    if any(part in lowered for part in _SECRET_NAME_PARTS):
        return True
    if _SECRET_VALUE_RE.fullmatch(value) is None:
        return False
    return (
        any(ch.isdigit() for ch in value)
        and any(ch.isupper() for ch in value)
        and any(ch.islower() for ch in value)
    )


__all__ = [
    "SBX_ENV_NAMES",
    "SECRET_MASK",
    "EnvEntry",
    "SandboxEnv",
    "SandboxEnvValue",
    "image_effective_env",
    "is_secret_like",
    "parse_printenv",
    "sandbox_env_entry",
]
