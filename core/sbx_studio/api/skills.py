"""Маршруты навыков агентов (FR-SKL-01…05, SC-28).

Тонкий слой без бизнес-логики: чтение списка и предпросмотр импорта уходят в
поток (``asyncio.to_thread``), меняющие действия подаются операциями
``skills.add/import/update/remove`` (202). Ошибки службы переводятся в
``ApiError``: по умолчанию 409, ``skills.not_found`` — 404, без клиента
``sbx`` — 503 ``system.no_sbx``.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.errors import ApiError
from sbx_studio.ops.models import Operation
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError
from sbx_studio.skills.service import (
    SkillsImportPreview,
    SkillsService,
    SkillsView,
)

STATUS_BY_CODE: dict[str, int] = {
    "skills.not_found": 404,
    "system.no_sbx": 503,
}


class SkillsImportBody(CamelModel):
    """Тело POST /skills/import: заменять ли существующие навыки (``--force``)."""

    force: bool = Field(default_factory=lambda: False)


class SkillsAddBody(CamelModel):
    """Тело POST /skills/add: репозиторий, выбранные навыки и ``--force``."""

    repository: str
    skills: list[str] = Field(default_factory=list)
    force: bool = Field(default_factory=lambda: False)


class SkillsUpdateBody(CamelModel):
    """Тело POST /skills/update: имена навыков; пусто — обновить все."""

    skills: list[str] = Field(default_factory=list)


def translate_error(error: CodeError) -> ApiError:
    """Кодированная ошибка службы → ошибка API со статусом по коду."""
    return ApiError(
        STATUS_BY_CODE.get(error.body.code, 409),
        error.body.code,
        params=dict(error.body.params),
        technical=error.body.technical,
        details=list(error.body.details),
        hints=list(error.body.hints),
        output=error.body.output,
    )


def _call[T](action: Callable[[], T]) -> T:
    try:
        return action()
    except CodeError as error:
        raise translate_error(error) from error


def build_skills_router(service: SkillsService) -> APIRouter:
    """Роутер навыков; версию префиксом добавляет корень композиции."""
    router = APIRouter()

    @router.get("/skills", response_model=SkillsView)
    async def list_skills() -> SkillsView:
        return await asyncio.to_thread(_call, service.listing)

    @router.post("/skills/import/preview", response_model=SkillsImportPreview)
    async def preview_skills_import() -> SkillsImportPreview:
        return await asyncio.to_thread(_call, service.preview)

    @router.post("/skills/import", status_code=202, response_model=Operation)
    async def import_skills(request: SkillsImportBody) -> Operation:
        return _call(lambda: service.submit_import(request.force))

    @router.post("/skills/add", status_code=202, response_model=Operation)
    async def add_skills(request: SkillsAddBody) -> Operation:
        return _call(lambda: service.submit_add(request.repository, request.skills, request.force))

    @router.post("/skills/update", status_code=202, response_model=Operation)
    async def update_skills(request: SkillsUpdateBody) -> Operation:
        return _call(lambda: service.submit_update(request.skills))

    @router.delete("/skills/{name}", status_code=202, response_model=Operation)
    async def remove_skill(name: str) -> Operation:
        return _call(lambda: service.submit_remove(name))

    return router


__all__ = [
    "STATUS_BY_CODE",
    "SkillsAddBody",
    "SkillsImportBody",
    "SkillsUpdateBody",
    "build_skills_router",
    "translate_error",
]
