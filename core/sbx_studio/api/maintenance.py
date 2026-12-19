"""Выход из Docker, обновление и сброс `sbx`: `/api/v1/system/{logout,update,reset}`.

T-3.6.5, T-3.6.8, T-3.6.6. Протокол `MaintenanceControl` — стык с пакетом
diagnostics: службу заводит корень композиции (`app/state.py`, `maintenance`).
Каждое действие — операция (202); подтверждение и предупреждения — в интерфейсе.
"""

from __future__ import annotations

from typing import Any, Protocol, cast

from fastapi import APIRouter

from sbx_studio.api.deps import StateDep
from sbx_studio.api.errors import ApiError, from_service
from sbx_studio.ops.models import Operation
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError

router = APIRouter(prefix="/system", tags=["maintenance"])


class MaintenanceControl(Protocol):
    """Стык службы обслуживания: выход, обновление, сброс."""

    def submit_logout(self) -> Operation:
        """Операция `system.logout`: остановить песочницы и отозвать вход в Docker."""

    async def submit_update(self) -> Operation:
        """Операция `system.update`: поставить скачанное демоном обновление `sbx`.

        Асинхронная: проверка демона читает CLI в потоке, подача — из цикла событий.
        """

    def submit_reset(self, *, preserve_secrets: bool) -> Operation:
        """Операция `system.reset` (третий класс опасности): вернуть `sbx` к исходному."""


class ResetBody(CamelModel):
    """Сброс `sbx`: сохранить ли сохранённые ключи (`--preserve-secrets`)."""

    preserve_secrets: bool = False


def _control(state: Any) -> MaintenanceControl:
    control = state.maintenance
    if control is None:
        raise ApiError(503, "system.no_sbx", technical="maintenance service is unavailable")
    return cast(MaintenanceControl, control)


@router.post("/logout", status_code=202, response_model=Operation)
async def submit_logout(state: StateDep) -> Operation:
    """Операция `system.logout`."""
    try:
        return _control(state).submit_logout()
    except CodeError as error:
        raise from_service(error) from error


@router.post("/update", status_code=202, response_model=Operation)
async def submit_update(state: StateDep) -> Operation:
    """Операция `system.update`: обновление перезапускает демон и останавливает песочницы."""
    try:
        return await _control(state).submit_update()
    except CodeError as error:
        raise from_service(error) from error


@router.post("/reset", status_code=202, response_model=Operation)
async def submit_reset(state: StateDep, body: ResetBody | None = None) -> Operation:
    """Операция `system.reset`; без тела ключи не сохраняются."""
    try:
        preserve = body.preserve_secrets if body is not None else False
        return _control(state).submit_reset(preserve_secrets=preserve)
    except CodeError as error:
        raise from_service(error) from error


__all__ = ["MaintenanceControl", "router"]
