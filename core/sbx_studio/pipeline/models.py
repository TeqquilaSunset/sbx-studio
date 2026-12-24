"""Модели API конвейера сборки: отчёт о сборке и предпроверка (10.9).

Поля — в camelCase (общая база `CamelModel`); время — UTC ISO 8601 с
миллисекундами (`UtcDateTime`). Поля, которые всегда присутствуют в ответе,
объявлены без значений по умолчанию.
"""

from __future__ import annotations

import warnings

from pydantic import Field

from sbx_studio.render.sources import SourceInputs
from sbx_studio.sbx.commands.build import CheckResult
from sbx_studio.shared.models import CamelModel, UtcDateTime
from sbx_studio.shared.problems import ErrorBody, Issue


class BuildReport(CamelModel):
    """Отчёт о сборке образа: `<библиотека>/.studio/images/<образ>/report.json`.

    Поля со значениями по умолчанию появились в версии 0.2: старые отчёты
    без них читаются (FR-IMG-17, FR-IMG-15, FR-IMG-12).
    """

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
    source_inputs: SourceInputs | None = None
    tool_overrides: dict[str, str] = Field(default_factory=dict)
    template_skipped: bool = False
    checked_at: UtcDateTime | None = None
    checked_by: str | None = None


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


class TemplateView(CamelModel):
    """Шаблон хранилища sbx: ссылка, образы текущей библиотеки и песочницы."""

    reference: str
    repository: str
    tag: str
    digest: str
    size: int | None = None
    flavor: str | None = None
    created_at: str | None = None
    images: list[str]
    sandboxes: list[str]


# Поле schema перекрывает устаревший метод BaseModel.schema: предупреждение Pydantic подавляется.
with warnings.catch_warnings():
    warnings.filterwarnings("ignore", message='Field name "schema"')

    class TarPassport(CamelModel):
        """Паспорт выпуска тара (5.9.1); значений ключей в нём нет."""

        schema: int  # type: ignore[assignment]
        image: str
        version: str
        title: str
        agent_kind: str
        agent_release: str | None
        server_port: int | None
        network_allow: list[str]
        env: list[str]
        provider: str | None
        certificates: list[str]
        sbx_version: str | None
        library_schema: int
        created_at: UtcDateTime
        size: int
        sha256: str
        template: str
        tar: str


class TarView(CamelModel):
    """Тар шаблона в каталоге `.studio/dist/` текущей библиотеки."""

    name: str
    size: int
    created_at: UtcDateTime
    sha256: str | None
    passport: TarPassport | None
    template: str | None
    image: str | None


class ReleaseStatus(CamelModel):
    """Готовность публикации релиза GitHub: есть ли `gh` и выполнен ли вход (T-3.5.2)."""

    available: bool
    logged_in: bool
    account: str | None


class KitZipView(CamelModel):
    """Архив кита образа в папке раздачи (T-3.5.3, FR-DST-06)."""

    name: str
    path: str
    size: int
    sha256: str
    created_at: UtcDateTime
    image: str
    version: str
    files: list[str]


class TarRemoveResult(CamelModel):
    """Итог удаления тара раздачи: имя файла, признак удаления и ошибка (T-3.12.14)."""

    name: str
    removed: bool
    error: ErrorBody | None


__all__ = [
    "BuildAsset",
    "BuildReport",
    "KitZipView",
    "PreflightReport",
    "ReleaseStatus",
    "TarPassport",
    "TarRemoveResult",
    "TarView",
    "TemplateView",
]
