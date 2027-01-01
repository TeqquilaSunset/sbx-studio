"""Маршруты запуска профиля: ``POST /profiles/{id}/launch`` (T-2.4.5),
``POST /profiles/{id}/switch-release`` (T-3.14.10, FR-REG-17) и
``POST /catalog/launch`` (T-3.14.6, FR-REG-15).

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции. Логики
здесь нет: служба запуска подаёт операцию ``profile.launch`` или
``profile.switch_release``. Неизвестный профиль — 404 ``profile.not_found``,
неизвестное хранилище — 404 ``store.not_found``, выпуск — 404
``store.release_not_found``, без клиента ``sbx`` — 503 ``system.no_sbx``,
демо-режим — 409 ``system.demo``; недопустимая версия — 400
``store.version_invalid``, уже закреплённая версия — 400 ``profile.version_same``.
"""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.errors import ApiError
from sbx_studio.api.library import translate_error as translate_library_error
from sbx_studio.api.profiles import translate_error
from sbx_studio.launch.service import LaunchService
from sbx_studio.ops.models import Operation
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError


class CatalogLaunchRequest(CamelModel):
    """Тело POST /catalog/launch: хранилище, образ и версия выпуска (FR-REG-15)."""

    store_id: str = Field(min_length=1)
    image: str = Field(min_length=1)
    version: str = Field(min_length=1)


class ProfileSwitchReleaseBody(CamelModel):
    """Тело POST /profiles/{profile_id}/switch-release: новая версия образа (FR-REG-17)."""

    version: str = Field(min_length=1)


def _switch_release_error(error: CodeError) -> ApiError:
    """Ошибка переключения версии профиля → ошибка API со статусом по коду."""
    code = error.body.code
    if code == "system.no_sbx":
        return ApiError(
            503,
            "system.no_sbx",
            technical=error.body.technical or "sbx client is unavailable",
        )
    if code == "system.demo":
        return ApiError(
            409,
            "system.demo",
            params=dict(error.body.params),
            technical=error.body.technical,
        )
    if code == "profile.not_found":
        return ApiError(
            404,
            "profile.not_found",
            params=dict(error.body.params),
            technical=error.body.technical,
        )
    if code in ("store.version_invalid", "profile.version_same"):
        return ApiError(
            400,
            code,
            params=dict(error.body.params),
            technical=error.body.technical,
        )
    return translate_error(error)


def _catalog_launch_error(error: CodeError) -> ApiError:
    """Ошибка запуска из каталога → ошибка API; как у маршрутов хранилищ."""
    if error.body.code == "system.no_sbx":
        return ApiError(
            503,
            "system.no_sbx",
            technical=error.body.technical or "sbx client is unavailable",
        )
    if error.body.code == "store.passport_unavailable":
        return ApiError(
            404,
            error.body.code,
            params=dict(error.body.params),
            technical=error.body.technical,
            details=list(error.body.details),
            hints=list(error.body.hints),
            output=error.body.output,
        )
    return translate_library_error(error)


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

    @router.post("/catalog/launch", status_code=202, response_model=Operation)
    async def launch_catalog(request: CatalogLaunchRequest) -> Operation:
        """Запустить выпуск каталога одной операцией (``profile.launch``)."""
        try:
            return await service.launch_catalog(request.store_id, request.image, request.version)
        except CodeError as error:
            raise _catalog_launch_error(error) from error

    @router.post("/profiles/{profile_id}/switch-release", status_code=202, response_model=Operation)
    async def switch_profile_release(
        profile_id: str, request: ProfileSwitchReleaseBody
    ) -> Operation:
        """Переключить профиль на новую версию выпуска (``profile.switch_release``)."""
        try:
            return service.submit_switch_release(profile_id, request.version)
        except CodeError as error:
            raise _switch_release_error(error) from error

    return router


__all__ = [
    "CatalogLaunchRequest",
    "ProfileSwitchReleaseBody",
    "build_launch_router",
]
