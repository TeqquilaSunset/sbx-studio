"""Подписи паспорта выпуска `io.sbx-studio.*` в конфигурации образа (11.5.2, 5.9.1).

Паспорт в OCI-реестре едет метками конфигурации образа: ключ —
`io.sbx-studio.<поле>`, значение — строка; списки кодируются компактным JSON.
Скалярные поля пишутся как есть, отсутствующие необязательные поля не пишутся.
Схема 1 занимает 15-16 меток (CH-24: 202 метки ~18 КБ читаются без потерь).
Схема 2 добавляет необязательные `providers`, `certificatePems`, `resources` и
`volumes` (компактный JSON, пишутся только когда поле непустое); значения
ключей не хранятся ни в одном поле.
"""

from __future__ import annotations

import json
import warnings
from collections.abc import Mapping
from typing import Any, cast

from pydantic import Field, ValidationError

from sbx_studio.library.models import ImageResources, ImageVolume, Provider
from sbx_studio.shared.models import CamelModel

PASSPORT_LABEL_PREFIX = "io.sbx-studio."

#: Отсутствие метки в подписях; отдельный объект отличает его от JSON `null`.
_MISSING: object = object()


class PassportCertificate(CamelModel):
    """Открытый сертификат удостоверяющего центра в паспорте схемы 2 (5.9.1)."""

    name: str
    pem: str


class PassportProvider(Provider):
    """Описание провайдера в паспорте схемы 2: документ 5.2.3 и имя файла `id`."""

    id: str = Field(min_length=1)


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
        providers: list[PassportProvider] = Field(default_factory=list)
        certificate_pems: list[PassportCertificate] = Field(default_factory=list)
        resources: ImageResources | None = None
        volumes: list[ImageVolume] = Field(default_factory=list)


def _compact_json_list(values: list[str]) -> str:
    return json.dumps(values, ensure_ascii=False, separators=(",", ":"))


def _compact_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _label_error(suffix: str) -> ValueError:
    return ValueError(f"invalid passport label {PASSPORT_LABEL_PREFIX}{suffix}")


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
    if passport.providers:
        labels[f"{PASSPORT_LABEL_PREFIX}providers"] = _compact_json(
            [
                provider.model_dump(by_alias=True, exclude_none=True)
                for provider in passport.providers
            ]
        )
    if passport.certificate_pems:
        labels[f"{PASSPORT_LABEL_PREFIX}certificatePems"] = _compact_json(
            [item.model_dump(by_alias=True) for item in passport.certificate_pems]
        )
    if passport.resources is not None:
        labels[f"{PASSPORT_LABEL_PREFIX}resources"] = _compact_json(
            passport.resources.model_dump(by_alias=True, exclude_none=True)
        )
    if passport.volumes:
        labels[f"{PASSPORT_LABEL_PREFIX}volumes"] = _compact_json(
            [volume.model_dump(by_alias=True, exclude_none=True) for volume in passport.volumes]
        )
    return labels


def _decode_int(prefixed: Mapping[str, str], suffix: str) -> int | None:
    raw = prefixed.get(suffix)
    if raw is None:
        return None
    try:
        return int(raw)
    except ValueError as error:
        raise _label_error(suffix) from error


def _decode_json_label(prefixed: Mapping[str, str], suffix: str) -> object:
    raw = prefixed.get(suffix)
    if raw is None:
        return _MISSING
    try:
        return json.loads(raw)
    except json.JSONDecodeError as error:
        raise _label_error(suffix) from error


def _decode_string_list(prefixed: Mapping[str, str], suffix: str) -> list[str]:
    value = _decode_json_label(prefixed, suffix)
    if value is _MISSING:
        return []
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise _label_error(suffix)
    return [cast(str, item) for item in value]


def _decode_providers(prefixed: Mapping[str, str]) -> list[PassportProvider]:
    value = _decode_json_label(prefixed, "providers")
    if value is _MISSING:
        return []
    if not isinstance(value, list):
        raise _label_error("providers")
    providers: list[PassportProvider] = []
    for item in value:
        if not isinstance(item, dict):
            raise _label_error("providers")
        try:
            providers.append(PassportProvider.model_validate(cast(dict[str, Any], item)))
        except ValidationError as error:
            raise _label_error("providers") from error
    return providers


def _decode_certificate_pems(prefixed: Mapping[str, str]) -> list[PassportCertificate]:
    value = _decode_json_label(prefixed, "certificatePems")
    if value is _MISSING:
        return []
    if not isinstance(value, list):
        raise _label_error("certificatePems")
    certificates: list[PassportCertificate] = []
    for item in value:
        if not isinstance(item, dict):
            raise _label_error("certificatePems")
        try:
            certificates.append(PassportCertificate.model_validate(cast(dict[str, Any], item)))
        except ValidationError as error:
            raise _label_error("certificatePems") from error
    return certificates


def _decode_resources(prefixed: Mapping[str, str]) -> ImageResources | None:
    value = _decode_json_label(prefixed, "resources")
    if value is _MISSING:
        return None
    if not isinstance(value, dict):
        raise _label_error("resources")
    try:
        return ImageResources.model_validate(cast(dict[str, Any], value))
    except ValidationError as error:
        raise _label_error("resources") from error


def _decode_volumes(prefixed: Mapping[str, str]) -> list[ImageVolume]:
    value = _decode_json_label(prefixed, "volumes")
    if value is _MISSING:
        return []
    if not isinstance(value, list):
        raise _label_error("volumes")
    volumes: list[ImageVolume] = []
    for item in value:
        if not isinstance(item, dict):
            raise _label_error("volumes")
        try:
            volumes.append(ImageVolume.model_validate(cast(dict[str, Any], item)))
        except ValidationError as error:
            raise _label_error("volumes") from error
    return volumes


def passport_from_labels(labels: Mapping[str, str]) -> ReleasePassport | None:
    """Читает паспорт из меток; без `image` и `version` возвращает `None`.

    Неизвестные метки `io.sbx-studio.*` игнорируются; битое значение известного
    поля поднимает `ValueError`. Без метки `schema` паспорт читается как схема 1.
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
        providers=_decode_providers(prefixed),
        certificate_pems=_decode_certificate_pems(prefixed),
        resources=_decode_resources(prefixed),
        volumes=_decode_volumes(prefixed),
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
    "PassportCertificate",
    "PassportProvider",
    "ReleasePassport",
    "config_labels",
    "passport_from_config",
    "passport_from_labels",
    "passport_to_labels",
]
