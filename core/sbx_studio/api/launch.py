"""Маршрут запуска профиля: ``POST /profiles/{id}/launch`` (T-2.4.5).

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции. Логики
здесь нет: служба запуска подаёт операцию ``profile.launch``. Неизвестный
профиль — 404 ``profile.not_found``, без клиента ``sbx`` — 503 ``system.no_sbx``.
"""

from __future__ import annotations

from fastapi import APIRouter

from sbx_studio.api.errors import ApiError
from sbx_studio.api.profiles import translate_error
from sbx_studio.launch.service import LaunchService
from sbx_studio.ops.models import Operation
from sbx_studio.shared.problems import CodeError


def build_launch_router(service: LaunchService) -> APIRouter:
    """Роутер запуска профиля; зависимости переданы готовыми — логики в api нет."""
    router = APIRouter()

    @router.post("/profiles/{profile_id}/launch", status_code=202, response_model=Operation)
    async def launch_profile(profile_id: str) -> Operation:
        """Подать операцию запуска профиля (``profile.launch``)."""
        try:
            return service.submit(profile_id)
        except CodeError as error:
            if error.body.code == "system.no_sbx":
                raise ApiError(
                    503,
                    "system.no_sbx",
                    technical=error.body.technical or "sbx client is unavailable",
                ) from error
            if error.body.code == "profile.not_found":
                raise ApiError(
                    404,
                    "profile.not_found",
                    params=dict(error.body.params),
                    technical=error.body.technical,
                ) from error
            raise translate_error(error) from error

    return router


__all__ = ["build_launch_router"]
