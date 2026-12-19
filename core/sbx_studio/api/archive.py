"""Диагностический архив: `/api/v1/system/diagnostics-archive` (FR-DIA-09, T-3.6.7).

Протокол `ArchiveControl` — стык с пакетом diagnostics: службу заводит корень
композиции (`app/state.py`, `archive_service`). Состав показывается до экспорта;
сборка — операцией `system.diagnostics_export` (202).
"""

from __future__ import annotations

import asyncio
from typing import Any, Protocol, cast

from fastapi import APIRouter

from sbx_studio.api.deps import StateDep
from sbx_studio.api.errors import ApiError, from_service
from sbx_studio.diagnostics.archive import (
    DESTINATION_INVALID_CODE,
    ArchiveEntryId,
    ArchivePlan,
    ArchiveRequest,
)
from sbx_studio.ops.models import Operation
from sbx_studio.shared.problems import CodeError

router = APIRouter(prefix="/system", tags=["diagnostics-archive"])

#: Коды службы, означающие неверный запрос; остальные — 503.
_VALIDATION = frozenset({DESTINATION_INVALID_CODE})


class ArchiveControl(Protocol):
    """Стык службы диагностического архива."""

    def plan(self) -> ArchivePlan: ...

    def submit(self, destination: str, entries: list[ArchiveEntryId]) -> Operation:
        """Операция `system.diagnostics_export`: собрать архив в папку."""


def _service(state: Any) -> ArchiveControl:
    service = state.archive_service
    if service is None:
        raise ApiError(503, "system.no_sbx", technical="archive service is unavailable")
    return cast(ArchiveControl, service)


@router.get("/diagnostics-archive", response_model=ArchivePlan)
async def read_archive_plan(state: StateDep) -> ArchivePlan:
    """Состав архива: что доступно, что включено по умолчанию и куда предлагается сохранить."""
    try:
        return await asyncio.to_thread(_service(state).plan)
    except CodeError as error:
        raise from_service(error) from error


@router.post("/diagnostics-archive", status_code=202, response_model=Operation)
async def submit_archive(body: ArchiveRequest, state: StateDep) -> Operation:
    """Операция `system.diagnostics_export`; папка недоступна — 400."""
    try:
        return _service(state).submit(body.destination, list(body.entries))
    except CodeError as error:
        raise from_service(error, validation=_VALIDATION) from error


__all__ = ["ArchiveControl", "router"]
