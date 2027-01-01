"""Маршруты профиля компании из хранилища (FR-REG-14, SC-35, T-3.14.16).

Тонкий слой без бизнес-логики: сведения о профиле, предпросмотр «что
изменится» и подача операции применения `company.apply` (202). Ошибки службы
переводятся общим помощником хранилищ; без клиента ``sbx`` — 503
``system.no_sbx``, демо-режим — 409 ``system.demo``, нет профиля — 404
``company.profile_not_found``, файловое хранилище — 400
``store.kind_unsupported``.
"""

from __future__ import annotations

from fastapi import APIRouter

from sbx_studio.api.errors import ApiError
from sbx_studio.api.library import translate_error
from sbx_studio.company.service import (
    CompanyApplyPreview,
    CompanyProfileService,
    CompanyProfileSummary,
)
from sbx_studio.ops.models import Operation
from sbx_studio.shared.problems import CodeError


def _translate(error: CodeError) -> ApiError:
    """Ошибка службы профиля компании → ошибка API; нет клиента sbx — 503."""
    if error.body.code == "system.no_sbx":
        return ApiError(
            503,
            "system.no_sbx",
            technical=error.body.technical or "sbx client is unavailable",
        )
    return translate_error(error)


def build_company_router(service: CompanyProfileService) -> APIRouter:
    """Роутер профиля компании; префикс версии добавляет композиция."""
    router = APIRouter(tags=["company"])

    @router.get("/stores/{store_id}/company-profile", response_model=CompanyProfileSummary)
    async def company_profile_summary(store_id: str) -> CompanyProfileSummary:
        """Сведения о профиле компании в хранилище: есть ли он и какой версии."""
        try:
            return await service.summary(store_id)
        except CodeError as error:
            raise _translate(error) from error

    @router.get("/stores/{store_id}/company-profile/preview", response_model=CompanyApplyPreview)
    async def company_profile_preview(store_id: str) -> CompanyApplyPreview:
        """Предпросмотр «что изменится» без применения профиля."""
        try:
            return await service.preview(store_id)
        except CodeError as error:
            raise _translate(error) from error

    @router.post(
        "/stores/{store_id}/company-profile/apply",
        status_code=202,
        response_model=Operation,
    )
    async def company_profile_apply(store_id: str) -> Operation:
        """Подать операцию `company.apply`: применить настройки профиля компании."""
        try:
            return await service.submit_apply(store_id)
        except CodeError as error:
            raise _translate(error) from error

    return router


__all__ = ["build_company_router"]
