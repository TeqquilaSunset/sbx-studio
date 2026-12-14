"""Текст для пользователя: код и параметры вместо готовой строки (NFR-L10N-03)."""

from __future__ import annotations

from pydantic import Field, JsonValue

from sbx_studio.shared.models import CamelModel

type Params = dict[str, JsonValue]


class Localized(CamelModel):
    """Перевод собирается в интерфейсе по коду; в журналах ядра остаётся код."""

    code: str
    params: Params = Field(default_factory=dict)
