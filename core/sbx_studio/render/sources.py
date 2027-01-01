"""Хеши состава образа — общий источник рендера и состояния образа (FR-IMG-17).

Значения ``SourceInputs`` совпадают с ``inputs`` манифеста ``render.json``:
образ, сетевые группы, провайдер и сертификаты. ``render_image`` берёт их
отсюда, поэтому отчёт о сборке и проверка расхождения считают один и тот же хеш.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from typing import Any

from sbx_studio.library.models import Image
from sbx_studio.render.ports import CertificateSource, GroupSource, ProviderSource
from sbx_studio.shared.models import CamelModel


class SourceInputs(CamelModel):
    """Хеши состава образа: документ, группы, провайдер и сертификаты."""

    image: str
    groups: dict[str, str]
    provider: dict[str, str] | None
    certificates: dict[str, str]


def hash_model(model: Any) -> str:
    """Хеш разобранной модели: канонический JSON без пробелов, ключи отсортированы."""
    payload = model.model_dump(mode="json", by_alias=True)
    # Пустой список томов и незаданные ресурсы не меняют состав образа: у образов
    # без них хеш прежний, иначе после обновления все образы показались бы
    # изменёнными (5.2.5, FR-IMG-17).
    if isinstance(payload, dict):
        if payload.get("volumes") == []:
            payload = {key: value for key, value in payload.items() if key != "volumes"}
        if payload.get("resources") is None:
            payload = {key: value for key, value in payload.items() if key != "resources"}
    text = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def source_inputs(
    *,
    image: Image,
    groups: Sequence[GroupSource],
    provider: ProviderSource | None,
    certificates: Sequence[CertificateSource],
) -> SourceInputs:
    """Текущие хеши входов образа — ровно те же значения, что пишет ``render_image``."""
    return SourceInputs(
        image=hash_model(image),
        groups={group.name: hash_model(group.model) for group in groups},
        provider=(
            {"name": provider.name, "sha256": hash_model(provider.model)}
            if provider is not None
            else None
        ),
        certificates={certificate.name: certificate.sha256 for certificate in certificates},
    )


__all__ = ["SourceInputs", "hash_model", "source_inputs"]
