"""Уровень журнала демона `sbx`: `/api/v1/system/log-level` (FR-DIA-11, T-3.6.4).

Протокол `LogLevelControl` — стык с пакетом diagnostics: службу заводит корень
композиции (`app/state.py`, `log_level_control`). Чтение — сразу, изменение —
операцией `system.log_level` (202).
"""

from __future__ import annotations

import asyncio
from typing import Any, Literal, Protocol, cast

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.deps import StateDep
from sbx_studio.api.errors import ApiError, from_service
from sbx_studio.diagnostics.log_level import INVALID_CODE, DaemonLogLevels
from sbx_studio.ops.models import Operation
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError

router = APIRouter(prefix="/system", tags=["log-level"])

#: Коды службы, означающие неверный запрос; остальные — 503.
_VALIDATION = frozenset({INVALID_CODE})


class LogLevelControl(Protocol):
    """Стык службы уровня журнала демона."""

    def levels(self) -> DaemonLogLevels: ...

    def submit(self, target: str, level: str) -> Operation:
        """Операция `system.log_level`: применить уровень к категории или всем."""


class LogLevelBody(CamelModel):
    """Категория (`proxy`, `general`) или `all` и имя уровня (`debug`, `info`, …)."""

    target: Literal["proxy", "general", "all"]
    level: str = Field(min_length=1, max_length=32, pattern=r"^[a-z][a-z0-9]*$")


def _control(state: Any) -> LogLevelControl:
    control = state.log_level_control
    if control is None:
        raise ApiError(503, "system.no_sbx", technical="log level service is unavailable")
    return cast(LogLevelControl, control)


@router.get("/log-level", response_model=DaemonLogLevels)
async def read_log_level(state: StateDep) -> DaemonLogLevels:
    """Действующие уровни журнала демона по категориям."""
    try:
        return await asyncio.to_thread(_control(state).levels)
    except CodeError as error:
        raise from_service(error) from error


@router.put("/log-level", status_code=202, response_model=Operation)
async def submit_log_level(body: LogLevelBody, state: StateDep) -> Operation:
    """Операция `system.log_level`; обработчик асинхронный — подача идёт в цикле событий."""
    try:
        return _control(state).submit(body.target, body.level)
    except CodeError as error:
        raise from_service(error, validation=_VALIDATION) from error


__all__ = ["LogLevelControl", "router"]
