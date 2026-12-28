"""Маршруты постоянных томов: список, карточка и удаление (FR-VOL-01…03).

Тонкий слой над службой ``volumes.service``: вызовы CLI уходят в поток, модели
отдаются в camelCase. Удаление — операция ``system.volume_remove``: проверка до
подачи отдаёт прежние коды (неизвестный том — 404 ``volume.not_found``;
песочница существует или том используется — 409 ``volume.in_use``), успех —
202 с операцией. Без клиента ``sbx`` — 503 ``system.no_sbx``, в демо-режиме —
409 ``system.demo``. Бизнес-логики в модуле нет.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable

from fastapi import APIRouter, Query

from sbx_studio.api.deps import StateDep
from sbx_studio.api.errors import ApiError
from sbx_studio.ops.models import Operation
from sbx_studio.shared.problems import CodeError
from sbx_studio.volumes.service import VolumeService, VolumeView

STATUS_BY_CODE: dict[str, int] = {
    "system.no_sbx": 503,
    "volume.in_use": 409,
    "volume.not_found": 404,
    "volume.remove_failed": 409,
}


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


def build_volumes_router(service: VolumeService) -> APIRouter:
    """Роутер томов; версию префиксом добавляет корень композиции."""
    router = APIRouter()

    @router.get("/volumes", response_model=list[VolumeView])
    async def list_volumes(sandbox: str | None = Query(default=None)) -> list[VolumeView]:
        return await asyncio.to_thread(_call, lambda: service.list(sandbox or None))

    @router.get("/volumes/{name}", response_model=VolumeView)
    async def read_volume(name: str) -> VolumeView:
        return await asyncio.to_thread(_call, lambda: service.read(name))

    @router.delete("/volumes/{name}", status_code=202, response_model=Operation)
    async def delete_volume(name: str, state: StateDep) -> Operation:
        if state.demo:
            raise ApiError(
                409,
                "system.demo",
                params={"action": "remove_volume"},
                technical="volumes action remove_volume is unavailable in demo mode",
            )
        await asyncio.to_thread(_call, lambda: service.check_removable(name))
        return _call(lambda: service.submit_remove(name))

    return router


__all__ = ["STATUS_BY_CODE", "build_volumes_router", "translate_error"]
