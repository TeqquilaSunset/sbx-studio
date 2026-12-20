"""Маршруты проверки «что если», подробностей правила и профилей (FR-NET-04, 09, 11, 12).

`/api/v1/network/check` (T-3.2.2), `/api/v1/network/rules/{rule_id}` (T-3.2.3),
`/api/v1/network/profiles` (T-3.2.5). Тонкий слой над службой ``network.inspect``:
все три — чтения, вызовы CLI уходят в поток (``asyncio.to_thread``).
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter

from sbx_studio.api.errors import ApiError, from_service
from sbx_studio.network.inspect import (
    INSPECT_NOT_FOUND_CODES,
    INSPECT_VALIDATION_CODES,
    NetworkInspectControl,
    PolicyCheckBody,
    PolicyCheckView,
    PolicyProfilesView,
    RuleDetailView,
)
from sbx_studio.shared.problems import CodeError


def _from_service(error: CodeError) -> ApiError:
    """Ошибка службы — ответ API: 400 проверка запроса, 404 правило не найдено, иначе 503."""
    return from_service(
        error,
        validation=INSPECT_VALIDATION_CODES,
        not_found=INSPECT_NOT_FOUND_CODES,
    )


def build_network_inspect_router(service: NetworkInspectControl) -> APIRouter:
    """Роутер проверки, подробностей и профилей; префикс версии добавляет корень композиции."""
    router = APIRouter(tags=["network-inspect"])

    @router.post("/network/check", response_model=PolicyCheckView)
    async def check_policy(request: PolicyCheckBody) -> PolicyCheckView:
        """«Что если»: разрешит ли политика доступ к адресу (в контексте песочницы)."""
        try:
            return await asyncio.to_thread(service.check, request)
        except CodeError as error:
            raise _from_service(error) from error

    @router.get("/network/rules/{rule_id}", response_model=RuleDetailView)
    async def read_rule(rule_id: str) -> RuleDetailView:
        """Подробности правила: источник, область, изменяемость и команда удаления."""
        try:
            return await asyncio.to_thread(service.rule_detail, rule_id)
        except CodeError as error:
            raise _from_service(error) from error

    @router.get("/network/profiles", response_model=PolicyProfilesView)
    async def read_profiles() -> PolicyProfilesView:
        """Профили управления с пометкой источника; без удалённого управления — пусто."""
        try:
            return await asyncio.to_thread(service.profiles)
        except CodeError as error:
            raise _from_service(error) from error

    return router


__all__ = ["build_network_inspect_router"]
