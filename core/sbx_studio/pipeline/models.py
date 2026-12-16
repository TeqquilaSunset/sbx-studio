"""Модели API конвейера сборки: отчёт о сборке и предпроверка (10.9).

Поля — в camelCase (общая база `CamelModel`); время — UTC ISO 8601 с
миллисекундами (`UtcDateTime`). Поля, которые всегда присутствуют в ответе,
объявлены без значений по умолчанию.
"""

from __future__ import annotations

from sbx_studio.sbx.commands.build import CheckResult
from sbx_studio.shared.models import CamelModel, UtcDateTime
from sbx_studio.shared.problems import Issue


class BuildReport(CamelModel):
    """Отчёт о сборке образа: `<библиотека>/.studio/images/<образ>/report.json`."""

    image: str
    version: str
    built_at: UtcDateTime
    operation_id: str
    duration_sec: float
    kit_tag: str | None
    template: str | None
    checks: list[CheckResult]
    passed: int
    failed: int
    skipped: int
    sandbox: str


class BuildAsset(CamelModel):
    """Ассет кита в предпроверке: цель, хеш, размер и наличие в кэше хоста."""

    target: str
    digest: str
    algorithm: str = "sha256"
    size: int | None = None
    cached: bool = False


class PreflightReport(CamelModel):
    """Предпроверка перед сборкой: что будет скачано и чего не хватает (FR-IMG-08)."""

    image: str
    version: str
    rendered: bool
    checks_script: bool
    assets: list[BuildAsset]
    download_count: int
    download_bytes: int | None
    problems: list[Issue]
    ready: bool


__all__ = ["BuildAsset", "BuildReport", "PreflightReport"]
