"""Занятое место, очистка и скорость записи: `/api/v1/system/disk-*` (T-3.6.2, T-3.6.3).

Протокол `DiskCare` — стык с пакетом diagnostics: службу заводит корень
композиции (`app/state.py`, `disk_care`). Логики в маршрутах нет. Служба
поднимает `CodeError`; его коды проверки запроса дают 400, остальные — 503
(нет `sbx`, демон не работает, сбой чтения `sbx df`).
"""

from __future__ import annotations

import asyncio
from typing import Any, Protocol, cast

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.deps import StateDep
from sbx_studio.api.errors import ApiError, from_service
from sbx_studio.diagnostics.disk import (
    CLEANUP_EMPTY_CODE,
    DiskCleanupPreview,
    DiskSpeed,
    DiskUsage,
)
from sbx_studio.ops.models import Operation
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError

router = APIRouter(prefix="/system", tags=["disk"])

#: Коды службы, означающие неверный запрос; остальные — 503.
_VALIDATION = frozenset({CLEANUP_EMPTY_CODE})


class DiskCare(Protocol):
    """Стык служб места и скорости (FR-DIA-05, FR-DIA-04)."""

    def usage(self) -> DiskUsage:
        """Занятое место по `sbx df` и место на томе каталога состояния."""

    def cleanup_preview(self) -> DiskCleanupPreview:
        """Перечень остановленных песочниц, которые уберёт очистка (`prune --dry-run`)."""

    def submit_cleanup(self, candidates: list[str]) -> Operation:
        """Операция `system.disk_cleanup` по подтверждённому перечню имён."""

    def speed(self) -> DiskSpeed:
        """Пробная запись в каталог состояния `sbx` и вердикт."""


class DiskCleanupBody(CamelModel):
    """Имена песочниц из перечня, которые пользователь подтвердил.

    Пустой список допущён моделью, чтобы служба ответила кодом контракта
    ``cleanup.empty`` (400), а не общей ошибкой проверки запроса.
    """

    candidates: list[str] = Field(max_length=1000)


def _care(state: Any) -> DiskCare:
    care = state.disk_care
    if care is None:
        raise ApiError(503, "system.no_sbx", technical="disk service is unavailable")
    return cast(DiskCare, care)


@router.get("/disk-usage", response_model=DiskUsage)
async def read_disk_usage(state: StateDep) -> DiskUsage:
    """Занятое место: образы, контейнеры, тома, кеш реестра китов."""
    try:
        return await asyncio.to_thread(_care(state).usage)
    except CodeError as error:
        raise from_service(error) from error


@router.get("/disk-cleanup/preview", response_model=DiskCleanupPreview)
async def preview_disk_cleanup(state: StateDep) -> DiskCleanupPreview:
    """Что будет удалено очисткой; чтение, ничего не удаляет."""
    try:
        return await asyncio.to_thread(_care(state).cleanup_preview)
    except CodeError as error:
        raise from_service(error) from error


@router.post("/disk-cleanup", status_code=202, response_model=Operation)
async def submit_disk_cleanup(body: DiskCleanupBody, state: StateDep) -> Operation:
    """Операция `system.disk_cleanup`; перечень изменился с просмотра — операция не стартует."""
    try:
        return _care(state).submit_cleanup(body.candidates)
    except CodeError as error:
        raise from_service(error, validation=_VALIDATION) from error


@router.post("/disk-speed", response_model=DiskSpeed)
async def measure_disk_speed(state: StateDep) -> DiskSpeed:
    """Пробная запись в каталог состояния `sbx`: скорость и вердикт «качается» или «стоит»."""
    try:
        return await asyncio.to_thread(_care(state).speed)
    except CodeError as error:
        raise from_service(error) from error


__all__ = ["DiskCare", "router"]
