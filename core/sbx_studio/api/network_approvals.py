"""Маршруты входящих разрешений: `/api/v1/network/approvals` (FR-NET-08, T-3.2.1).

Тонкий слой над службой ``network.approvals``: чтения уходят в поток
(``asyncio.to_thread``), ответ подаётся операцией ``policy.approval`` (202).
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter

from sbx_studio.api.errors import ApiError, from_service
from sbx_studio.network.approvals import (
    APPROVAL_CONFLICT_CODES,
    APPROVAL_NOT_FOUND_CODES,
    APPROVAL_VALIDATION_CODES,
    ApprovalDetailView,
    ApprovalRespondBody,
    ApprovalsControl,
    ApprovalView,
)
from sbx_studio.ops.models import Operation
from sbx_studio.shared.problems import CodeError


def _from_service(error: CodeError) -> ApiError:
    """Ошибка службы — ответ API: 400 проверка, 404 нет запроса, 409 уже отвечено, иначе 503."""
    return from_service(
        error,
        validation=APPROVAL_VALIDATION_CODES,
        not_found=APPROVAL_NOT_FOUND_CODES,
        conflict=APPROVAL_CONFLICT_CODES,
    )


def build_network_approvals_router(service: ApprovalsControl) -> APIRouter:
    """Роутер входящих разрешений; префикс версии добавляет корень композиции."""
    router = APIRouter(tags=["network-approvals"])

    @router.get("/network/approvals", response_model=list[ApprovalView])
    async def list_approvals() -> list[ApprovalView]:
        """Ожидающие ответа запросы доступа; без значения — только адрес и причина."""
        try:
            return await asyncio.to_thread(service.list)
        except CodeError as error:
            raise _from_service(error) from error

    @router.get("/network/approvals/{approval_id}", response_model=ApprovalDetailView)
    async def read_approval(approval_id: str) -> ApprovalDetailView:
        """Карточка запроса: что именно спрашивают и какие варианты ответа предлагает CLI."""
        try:
            return await asyncio.to_thread(service.detail, approval_id)
        except CodeError as error:
            raise _from_service(error) from error

    @router.post(
        "/network/approvals/{approval_id}/respond",
        status_code=202,
        response_model=Operation,
    )
    async def respond_approval(approval_id: str, request: ApprovalRespondBody) -> Operation:
        """Ответ операцией `policy.approval`: разрешить или отклонить выбранным вариантом.

        Предпроверка (вариант, существование запроса) читает список в потоке до
        операции: 400/404/409 уходят сразу, 202 — только для поданной операции.
        """
        try:
            return await service.submit_respond(approval_id, request.option)
        except CodeError as error:
            raise _from_service(error) from error

    return router


__all__ = ["build_network_approvals_router"]
