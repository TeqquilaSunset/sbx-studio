"""Подписи паспорта выпуска `io.sbx-studio.*` в конфигурации образа (11.5.2, 5.9.1).

Паспорт в OCI-реестре едет метками конфигурации образа: ключ —
`io.sbx-studio.<поле>`, значение — строка; списки кодируются компактным JSON.
Скалярные поля пишутся как есть, отсутствующие необязательные поля не пишутся.
Полный паспорт занимает 15-16 меток (CH-24: 202 метки ~18 КБ читаются без
потерь).
"""

from __future__ import annotations

import json
import warnings
from collections.abc import Mapping
from typing import Any, cast

from pydantic import Field

from sbx_studio.shared.models import CamelModel

PASSPORT_LABEL_PREFIX = "io.sbx-studio."

# Поле schema перекрывает устаревший метод BaseModel.schema — предупреждение подавляем.
with warnings.catch_warnings():
    warnings.filterwarnings("ignore", message='Field name "schema"')

    class ReleasePassport(CamelModel):
        """Паспорт выпуска в реестре (5.9.1); значений ключей в нём нет."""

        schema: int = 1  # type: ignore[assignment]
        image: str
        version: str
        title: str = ""
        agent_kind: str = ""
        agent_release: str | None = None
        server_port: int | None = None
        network_allow: list[str] = Field(default_factory=list)
        env: list[str] = Field(default_factory=list)
        provider: str | None = None
        certificates: list[str] = Field(default_factory=list)
        sbx_version: str | None = None
        library_schema: int | None = None
        created_at: str | None = None
        size: int | None = None
        sha256: str | None = None


def _compact_json_list(values: list[str]) -> str:
    return json.dumps(values, ensure_ascii=False, separators=(",", ":"))


def passport_to_labels(passport: ReleasePassport) -> dict[str, str]:
    """Собирает метки `io.sbx-studio.*` из паспорта; `None`-поля опускаются."""
    labels: dict[str, str] = {
        f"{PASSPORT_LABEL_PREFIX}schema": str(passport.schema),
        f"{PASSPORT_LABEL_PREFIX}image": passport.image,
        f"{PASSPORT_LABEL_PREFIX}version": passport.version,
        f"{PASSPORT_LABEL_PREFIX}title": passport.title,
        f"{PASSPORT_LABEL_PREFIX}agent.kind": passport.agent_kind,
        f"{PASSPORT_LABEL_PREFIX}network.allow": _compact_json_list(passport.network_allow),
        f"{PASSPORT_LABEL_PREFIX}env": _compact_json_list(passport.env),
        f"{PASSPORT_LABEL_PREFIX}certificates": _compact_json_list(passport.certificates),
    }
    optional_scalars: tuple[tuple[str, str | int | None], ...] = (
        ("agent.release", passport.agent_release),
        ("server.port", passport.server_port),
        ("provider", passport.provider),
        ("sbxVersion", passport.sbx_version),
        ("librarySchema", passport.library_schema),
        ("createdAt", passport.created_at),
        ("size", passport.size),
        ("sha256", passport.sha256),
    )
    for suffix, value in optional_scalars:
        if value is not None:
            labels[f"{PASSPORT_LABEL_PREFIX}{suffix}"] = str(value)
    return labels


def _decode_int(prefixed: Mapping[str, str], suffix: str) -> int | None:
    raw = prefixed.get(suffix)
    if raw is None:
        return None
    try:
        return int(raw)
    except ValueError as error:
        raise ValueError(f"invalid passport label {PASSPORT_LABEL_PREFIX}{suffix}") from error


def _decode_string_list(prefixed: Mapping[str, str], suffix: str) -> list[str]:
    raw = prefixed.get(suffix)
    if raw is None:
        return []
    try:
        value: Any = json.loads(raw)
    except json.JSONDecodeError as error:
        raise ValueError(
            f"invalid passport label {PASSPORT_LABEL_PREFIX}{suffix}",
        ) from error
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise ValueError(f"invalid passport label {PASSPORT_LABEL_PREFIX}{suffix}")
    return [cast(str, item) for item in value]


def passport_from_labels(labels: Mapping[str, str]) -> ReleasePassport | None:
    """Читает паспорт из меток; без `image` и `version` возвращает `None`.

    Неизвестные метки `io.sbx-studio.*` игнорируются; битое значение известного
    поля поднимает `ValueError`.
    """
    prefixed = {
        key[len(PASSPORT_LABEL_PREFIX) :]: value
        for key, value in labels.items()
        if key.startswith(PASSPORT_LABEL_PREFIX)
    }
    image = prefixed.get("image")
    version = prefixed.get("version")
    if not image or not version:
        return None
    schema = _decode_int(prefixed, "schema")
    return ReleasePassport(
        schema=1 if schema is None else schema,
        image=image,
        version=version,
        title=prefixed.get("title", ""),
        agent_kind=prefixed.get("agent.kind", ""),
        agent_release=prefixed.get("agent.release"),
        server_port=_decode_int(prefixed, "server.port"),
        network_allow=_decode_string_list(prefixed, "network.allow"),
        env=_decode_string_list(prefixed, "env"),
        provider=prefixed.get("provider"),
        certificates=_decode_string_list(prefixed, "certificates"),
        sbx_version=prefixed.get("sbxVersion"),
        library_schema=_decode_int(prefixed, "librarySchema"),
        created_at=prefixed.get("createdAt"),
        size=_decode_int(prefixed, "size"),
        sha256=prefixed.get("sha256"),
    )


def config_labels(config: Mapping[str, Any]) -> dict[str, str]:
    """Метки образа из документа конфигурации (`config.Labels`)."""
    labels: Any = None
    config_block = config.get("config")
    if isinstance(config_block, Mapping):
        block = cast(Mapping[str, Any], config_block)
        labels = block.get("Labels")
        if labels is None:
            labels = block.get("labels")
    if labels is None:
        labels = config.get("Labels")
        if labels is None:
            labels = config.get("labels")
    if not isinstance(labels, Mapping):
        return {}
    result: dict[str, str] = {}
    for key, value in labels.items():
        if isinstance(key, str) and isinstance(value, str):
            result[key] = value
    return result


def passport_from_config(config: Mapping[str, Any]) -> ReleasePassport | None:
    """Паспорт из документа конфигурации образа; без подписей — `None`."""
    return passport_from_labels(config_labels(config))


__all__ = [
    "PASSPORT_LABEL_PREFIX",
    "ReleasePassport",
    "config_labels",
    "passport_from_config",
    "passport_from_labels",
    "passport_to_labels",
]
