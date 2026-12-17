"""Маршруты профилей запуска: список, карточка, правка и пароль сервера (FR-PRF-01, FR-PRF-06).

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции. Логики
здесь нет: вызовы службы уходят в поток (`asyncio.to_thread`), `CodeError`
переводится в `ApiError` со статусом HTTP по таблице кодов, как в библиотеке.
Значение пароля отдаётся только маршрутом `GET /profiles/{id}/password`.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable

from fastapi import APIRouter

from sbx_studio.api.errors import ApiError
from sbx_studio.profiles.models import (
    PasswordInfo,
    PasswordValue,
    Profile,
    ProfileExport,
    ProfileImportResult,
    ProfileRequest,
    ProfileView,
    SbxenvExport,
    require_profile_id,
)
from sbx_studio.profiles.service import ProfileService
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shell.shortcuts import (
    ShortcutCreateBody,
    ShortcutInfo,
    ShortcutLocation,
    ShortcutService,
    profiles_title_lookup,
)

STATUS_BY_CODE: dict[str, int] = {
    "library.no_current": 409,
    "profile.already_exists": 409,
    "profile.export_invalid": 400,
    "profile.file_invalid": 400,
    "profile.id_invalid": 400,
    "profile.not_found": 404,
    "profile.password_missing": 404,
    "render.image_not_found": 404,
    "shortcut.unsupported_platform": 409,
    "shortcut.requires_desktop_app": 409,
    "shortcut.create_failed": 409,
}


def translate_error(error: CodeError) -> ApiError:
    """Кодированная ошибка службы -> ошибка API со статусом HTTP."""
    return ApiError(
        STATUS_BY_CODE.get(error.body.code, 409),
        error.body.code,
        params=dict(error.body.params),
        technical=error.body.technical,
        details=list(error.body.details),
        hints=list(error.body.hints),
    )


def call_service[T](action: Callable[[], T]) -> T:
    """Синхронный вызов службы с переводом ошибок; из эндпоинта - через to_thread."""
    try:
        return action()
    except CodeError as error:
        raise translate_error(error) from error


class PasswordReplaceBody(CamelModel):
    """Тело замены пароля: новое значение; без значения пароль генерируется."""

    value: str | None = None


class ProfileDuplicateBody(CamelModel):
    """Тело дублирования профиля: новый идентификатор и необязательный заголовок."""

    id: str = ""
    title: str | None = None


class ProfileImportBody(CamelModel):
    """Тело импорта профиля: документ файла экспорта и необязательный новый id."""

    document: ProfileExport
    id: str | None = None


def _profile_from_body(profile_id: str, request: ProfileRequest) -> Profile:
    data = request.model_dump(mode="json", by_alias=True)
    data["id"] = profile_id
    if request.server.password is not None:
        server_data = dict(data.get("server", {}))
        server_data["password"] = request.server.password
        data["server"] = server_data
    return Profile.model_validate(data)


def build_profiles_router(
    service: ProfileService,
    shortcuts: ShortcutService | None = None,
) -> APIRouter:
    """Роутер профилей; зависимости переданы готовыми - логики в api нет."""
    shortcut_service = (
        shortcuts
        if shortcuts is not None
        else ShortcutService(
            desktop_executable=None,
            desktop_args=[],
            profile_title=profiles_title_lookup(service),
        )
    )
    router = APIRouter()

    @router.get("/profiles", response_model=list[ProfileView])
    async def list_profiles() -> list[ProfileView]:
        return await asyncio.to_thread(call_service, service.views)

    @router.post("/profiles", status_code=201, response_model=ProfileView)
    async def create_profile(request: ProfileRequest) -> ProfileView:
        return await asyncio.to_thread(call_service, lambda: service.create(request))

    # Импорт объявлен раньше `/profiles/{profile_id}`: иначе POST /profiles/import
    # попал бы в маршрут создания профиля с идентификатором «import».
    @router.post("/profiles/import", status_code=201, response_model=ProfileImportResult)
    async def import_profile(request: ProfileImportBody) -> ProfileImportResult:
        return await asyncio.to_thread(
            call_service,
            lambda: service.import_document(request.document, new_id=request.id),
        )

    @router.get("/profiles/{profile_id}", response_model=ProfileView)
    async def read_profile(profile_id: str) -> ProfileView:
        return await asyncio.to_thread(call_service, lambda: service.view(profile_id))

    @router.put("/profiles/{profile_id}", response_model=ProfileView)
    async def update_profile(profile_id: str, request: ProfileRequest) -> ProfileView:
        def action() -> ProfileView:
            require_profile_id(profile_id)
            if request.id and request.id != profile_id:
                raise CodeError(
                    ErrorBody(
                        code="profile.id_invalid",
                        params={"id": request.id},
                        technical="profile id in body does not match path",
                    )
                )
            profile = _profile_from_body(profile_id, request)
            return service.update(profile)

        return await asyncio.to_thread(call_service, action)

    @router.delete("/profiles/{profile_id}", status_code=204)
    async def delete_profile(profile_id: str) -> None:
        def action() -> None:
            if not service.delete(profile_id):
                raise CodeError(ErrorBody(code="profile.not_found", params={"id": profile_id}))

        await asyncio.to_thread(call_service, action)

    @router.post("/profiles/{profile_id}/duplicate", status_code=201, response_model=ProfileView)
    async def duplicate_profile(profile_id: str, request: ProfileDuplicateBody) -> ProfileView:
        return await asyncio.to_thread(
            call_service,
            lambda: service.duplicate(profile_id, request.id, request.title),
        )

    @router.post("/profiles/{profile_id}/sbxenv", response_model=SbxenvExport)
    async def export_sbxenv(profile_id: str) -> SbxenvExport:
        return await asyncio.to_thread(call_service, lambda: service.sbxenv(profile_id))

    @router.get("/profiles/{profile_id}/export", response_model=ProfileExport)
    async def export_profile(profile_id: str) -> ProfileExport:
        return await asyncio.to_thread(call_service, lambda: service.export(profile_id))

    @router.post("/profiles/{profile_id}/password/ensure", response_model=PasswordInfo)
    async def ensure_password(profile_id: str) -> PasswordInfo:
        return await asyncio.to_thread(call_service, lambda: service.ensure_password(profile_id))

    @router.get("/profiles/{profile_id}/password", response_model=PasswordValue)
    async def show_password(profile_id: str) -> PasswordValue:
        return await asyncio.to_thread(call_service, lambda: service.show_password(profile_id))

    @router.post("/profiles/{profile_id}/password", response_model=PasswordInfo)
    async def replace_password(
        profile_id: str, request: PasswordReplaceBody | None = None
    ) -> PasswordInfo:
        value = request.value if request is not None else None
        return await asyncio.to_thread(
            call_service, lambda: service.replace_password(profile_id, value)
        )

    @router.post("/profiles/{profile_id}/shortcut", status_code=201, response_model=ShortcutInfo)
    async def create_profile_shortcut(profile_id: str, request: ShortcutCreateBody) -> ShortcutInfo:
        return await asyncio.to_thread(
            call_service,
            lambda: shortcut_service.create(profile_id, request.location),
        )

    @router.delete("/profiles/{profile_id}/shortcut", status_code=204)
    async def delete_profile_shortcut(profile_id: str, location: ShortcutLocation) -> None:
        await asyncio.to_thread(call_service, lambda: shortcut_service.delete(profile_id, location))

    @router.get("/profiles/{profile_id}/shortcuts", response_model=list[ShortcutInfo])
    async def list_profile_shortcuts(profile_id: str) -> list[ShortcutInfo]:
        return await asyncio.to_thread(call_service, lambda: shortcut_service.list(profile_id))

    return router


__all__ = [
    "STATUS_BY_CODE",
    "PasswordReplaceBody",
    "ProfileDuplicateBody",
    "ProfileImportBody",
    "ShortcutCreateBody",
    "build_profiles_router",
    "call_service",
    "translate_error",
]
