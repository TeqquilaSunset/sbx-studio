"""Маршруты глобальной политики: смена режима и немедленное применение (FR-NET-10, T-3.2.4).

`/api/v1/network/policy/mode` — операция ``policy.init`` (202), смена через сброс:
локальные правила удаляются, демон перезапускается вместе с песочницами.
`/api/v1/network/policy/refresh` — операция ``policy.refresh`` (202). Показ режима
остаётся в ``api/network_rules.py`` (``GET /network/policy``).
"""

from __future__ import annotations

from fastapi import APIRouter

from sbx_studio.api.errors import ApiError, from_service
from sbx_studio.network.policy_mode import (
    POLICY_VALIDATION_CODES,
    GlobalPolicyControl,
    PolicyModeBody,
)
from sbx_studio.ops.models import Operation
from sbx_studio.shared.problems import CodeError


def _from_service(error: CodeError) -> ApiError:
    """Ошибка службы — ответ API: 400 неверный режим, иначе 503."""
    return from_service(error, validation=POLICY_VALIDATION_CODES)


def build_network_policy_router(service: GlobalPolicyControl) -> APIRouter:
    """Роутер глобальной политики; префикс версии добавляет корень композиции."""
    router = APIRouter(tags=["network-policy"])

    @router.post("/network/policy/mode", status_code=202, response_model=Operation)
    async def change_policy_mode(request: PolicyModeBody) -> Operation:
        """Операция `policy.init`: сменить режим глобальной политики (через сброс)."""
        try:
            return service.submit_mode(request.mode)
        except CodeError as error:
            raise _from_service(error) from error

    @router.post("/network/policy/refresh", status_code=202, response_model=Operation)
    async def refresh_policy() -> Operation:
        """Операция `policy.refresh`: применить правила удалённого управления немедленно."""
        try:
            return service.submit_refresh()
        except CodeError as error:
            raise _from_service(error) from error

    return router


__all__ = ["build_network_policy_router"]
