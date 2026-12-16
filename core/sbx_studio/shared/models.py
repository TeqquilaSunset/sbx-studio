"""Основа моделей: поля в коде — в snake_case, в JSON и YAML — в camelCase."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated

from pydantic import AwareDatetime, BaseModel, ConfigDict, PlainSerializer
from pydantic.alias_generators import to_camel


def format_utc(value: datetime) -> str:
    """Время — UTC в ISO 8601 с миллисекундами (раздел 10.9)."""
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("datetime without timezone")
    utc = value.astimezone(UTC)
    return f"{utc:%Y-%m-%dT%H:%M:%S}.{utc.microsecond // 1000:03d}Z"


def utcnow() -> datetime:
    return datetime.now(UTC)


UtcDateTime = Annotated[
    AwareDatetime, PlainSerializer(format_utc, return_type=str, when_used="json")
]


class CamelModel(BaseModel):
    """Базовая модель: неизвестные поля запрещены, имена принимаются в обоих видах."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        extra="forbid",
        validate_assignment=True,
    )


class DownloadProgress(CamelModel):
    """Прогресс загрузки ассета (FR-IMG-10); `rate` — байт в секунду, `stalled` — «стоит»."""

    done: int = 0
    total: int | None = None
    rate: float | None = None
    stalled: bool = False
