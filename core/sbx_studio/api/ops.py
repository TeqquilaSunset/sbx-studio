"""Маршруты операций: список, карточка, журнал с позиции, отмена (10.9, FR-OPS-01…04).

Собирается корнем композиции: `build_operation_router(engine, logs)`; подключается
с префиксом версии (`/api/v1`), сам роутер без префикса.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query, Response
from fastapi.responses import JSONResponse, PlainTextResponse

from sbx_studio.api.errors import conflict, not_found
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import Operation, OperationStatus

DEFAULT_LOG_LIMIT = 1_000


def build_operation_router(engine: OperationEngine, logs: OperationLogs) -> APIRouter:
    """Маршруты операций; зависимости переданы готовыми — логики в api нет."""
    router = APIRouter()

    @router.get("/operations")
    async def list_operations(
        limit: int = 50,
        status: OperationStatus | None = None,
    ) -> dict[str, list[Operation]]:
        """Список операций, новые сверху (FR-OPS-01)."""
        return {"items": engine.list(limit=limit, status=status)}

    @router.get("/operations/{op_id}")
    async def get_operation(op_id: str) -> Operation:
        """Карточка операции; интерфейс следит за ней по событиям `op.updated`."""
        operation = engine.get(op_id)
        if operation is None:
            raise not_found("operation.not_found", params={"id": op_id})
        return operation

    @router.get("/operations/{op_id}/log")
    async def get_operation_log(
        op_id: str,
        from_line: Annotated[int, Query(alias="from")] = 0,
        limit: int = DEFAULT_LOG_LIMIT,
        format: str = "json",  # noqa: A002 — имя параметра запроса зафиксировано контрактом
    ) -> Response:
        """Журнал с позиции: `LogPage` или сырой текст (FR-OPS-02)."""
        if engine.get(op_id) is None:
            raise not_found("operation.not_found", params={"id": op_id})
        if format == "text":
            text = logs.read_text(op_id, from_line=from_line, limit=limit)
            return PlainTextResponse(content=text, media_type="text/plain; charset=utf-8")
        page = logs.read(op_id, from_line=from_line, limit=limit)
        return JSONResponse(content=page.model_dump(mode="json", by_alias=True))

    @router.post("/operations/{op_id}/cancel")
    async def cancel_operation(op_id: str) -> Operation:
        """Отмена операции: статус `cancelling`, затем `interrupted` (FR-OPS-03)."""
        if engine.get(op_id) is None:
            raise not_found("operation.not_found", params={"id": op_id})
        operation = engine.cancel(op_id)
        if operation is None:
            raise conflict("operation.not_cancellable", params={"id": op_id})
        return operation

    return router
