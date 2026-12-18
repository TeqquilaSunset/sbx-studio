"""Служба навыков агентов: список, предпросмотр импорта и подача операций (FR-SKL).

Команды ``sbx skills`` работают без демона и без песочницы: хранилище навыков
лежит на хосте. Список даёт только имена; признака «из репозитория» нет —
обновление пробует команда и объясняет отказ ``skills.update_unsupported``.
Добавление проверяет адрес репозитория (``https://``-адрес Git или
``владелец/репозиторий``), удаление и обновление — имена навыков; ошибка адреса —
409 ``skills.repository_invalid``, имени — 404 ``skills.not_found``. Без клиента
``sbx`` — ``system.no_sbx``.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING

from sbx_studio.ops.models import Operation
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.skills import (
    SkillsImportPreview as SkillsImportPreviewRecord,
)
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sbx_studio.ops.engine import OperationEngine
    from sbx_studio.sbx.commands.skills import SkillsListing

#: Адрес репозитория: ``https://``-адрес Git или ``владелец/репозиторий``.
_REPOSITORY_URL_RE = re.compile(r"^https://[A-Za-z0-9.-]+(?::\d+)?/[^\s]+$")
_REPOSITORY_SHORT_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
#: Имя навыка в пути удаления (FR-SKL-05).
_SKILL_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")


class SkillView(CamelModel):
    """Строка списка навыков: только имя (``sbx skills ls`` не даёт источника)."""

    name: str


class SkillsView(CamelModel):
    """Список установленных навыков и хранилище на хосте (FR-SKL-01)."""

    store: str | None
    skills: list[SkillView]
    experimental: bool = True


class ImportDirectory(CamelModel):
    """Каталог агента хоста в предпросмотре импорта: путь и найден ли он."""

    path: str
    found: bool


class ImportItem(CamelModel):
    """Навык, который будет импортирован, и каталог-источник."""

    name: str
    source: str


class SkillsImportPreview(CamelModel):
    """Предпросмотр импорта: каталоги, навыки и итог ``Dry run`` (FR-SKL-03)."""

    directories: list[ImportDirectory]
    items: list[ImportItem]
    total: int


def repository_valid(repository: str) -> bool:
    """Проверка адреса репозитория навыков: ``https://``-адрес или ``владелец/репозиторий``."""
    value = repository.strip()
    if value == "":
        return False
    return bool(_REPOSITORY_URL_RE.fullmatch(value) or _REPOSITORY_SHORT_RE.fullmatch(value))


def validate_repository(repository: str) -> str:
    """Нормализованный адрес репозитория; недопустимый — ``skills.repository_invalid``."""
    value = repository.strip()
    if not repository_valid(value):
        raise CodeError(
            ErrorBody(
                code="skills.repository_invalid",
                params={"repository": value},
                technical=f"skills repository {repository!r} is invalid",
            )
        )
    return value


def validate_skill_name(name: str) -> None:
    """Имя навыка для удаления: ``^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$``."""
    if _SKILL_NAME_RE.fullmatch(name) is None:
        raise CodeError(
            ErrorBody(
                code="skills.not_found",
                params={"name": name},
                technical=f"skill name {name!r} is invalid",
            )
        )


def clean_names(names: Sequence[str]) -> list[str]:
    """Имена навыков из запроса: без пробелов по краям и пустых элементов."""
    return [name.strip() for name in names if name.strip()]


class SkillsService:
    """Служба навыков: чтение списка, предпросмотр и операции ``skills.*``."""

    def __init__(self, client: SbxApi | None, engine: OperationEngine) -> None:
        self._client = client
        self._engine = engine

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def listing(self) -> SkillsView:
        """Установленные навыки и путь хранилища на хосте (FR-SKL-01)."""
        client = self.require_client()
        listing: SkillsListing = client.list_skills()
        return SkillsView(
            store=listing.store,
            skills=[SkillView(name=name) for name in listing.skills],
        )

    def preview(self) -> SkillsImportPreview:
        """Сухой прогон импорта с компьютера (FR-SKL-03)."""
        client = self.require_client()
        preview: SkillsImportPreviewRecord = client.preview_skills_import()
        return SkillsImportPreview(
            directories=[
                ImportDirectory(path=item.path, found=item.found) for item in preview.directories
            ],
            items=[ImportItem(name=item.name, source=item.source) for item in preview.items],
            total=preview.total,
        )

    def submit_add(self, repository: str, names: Sequence[str], force: bool) -> Operation:
        """Подать операцию ``skills.add``: навыки из git-репозитория (FR-SKL-02)."""
        from sbx_studio.skills.operations import run_add

        self.require_client()
        clean_repository = validate_repository(repository)
        items = clean_names(names)
        return self._engine.submit(
            lambda ctx: run_add(ctx, self, clean_repository, items, force),
            type="skills.add",
            title=Localized(
                code="op.skills.add",
                params={"repository": clean_repository},
            ),
            object=clean_repository,
            cancellable=True,
        )

    def submit_import(self, force: bool) -> Operation:
        """Подать операцию ``skills.import``: импорт с компьютера (FR-SKL-03)."""
        from sbx_studio.skills.operations import run_import

        self.require_client()
        return self._engine.submit(
            lambda ctx: run_import(ctx, self, force),
            type="skills.import",
            title=Localized(code="op.skills.import"),
            object=None,
            cancellable=True,
        )

    def submit_update(self, names: Sequence[str]) -> Operation:
        """Подать операцию ``skills.update``: обновление навыков (FR-SKL-04)."""
        from sbx_studio.skills.operations import run_update

        self.require_client()
        items = clean_names(names)
        # Имена уходят в CLI позиционными аргументами: «--help» и прочие
        # недопустимые имена отсекаются до подачи, как при удалении.
        for item in items:
            validate_skill_name(item)
        title = (
            Localized(code="op.skills.update", params={"names": ", ".join(items)})
            if items
            else Localized(code="op.skills.update_all")
        )
        return self._engine.submit(
            lambda ctx: run_update(ctx, self, items),
            type="skills.update",
            title=title,
            object=None,
            cancellable=True,
        )

    def submit_remove(self, name: str) -> Operation:
        """Подать операцию ``skills.remove``: удаление навыка (FR-SKL-05)."""
        from sbx_studio.skills.operations import run_remove

        self.require_client()
        validate_skill_name(name)
        return self._engine.submit(
            lambda ctx: run_remove(ctx, self, name),
            type="skills.remove",
            title=Localized(code="op.skills.remove", params={"name": name}),
            object=name,
            cancellable=True,
        )


__all__ = [
    "ImportDirectory",
    "ImportItem",
    "SkillView",
    "SkillsImportPreview",
    "SkillsService",
    "SkillsView",
    "clean_names",
    "repository_valid",
    "validate_repository",
    "validate_skill_name",
]
