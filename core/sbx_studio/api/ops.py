"""Маршруты операций: список, карточка, журнал с позиции, отмена, повтор (10.9, FR-OPS-01…05).

Собирается корнем композиции: `build_operation_router(engine, logs, repeats)`;
подключается с префиксом версии (`/api/v1`), сам роутер без префикса. Параметры
страниц ограничены: журнал читается постранично, гигантский `limit` не втягивает
файл в память.
"""

from __future__ import annotations

import asyncio
import inspect
from typing import Annotated

from fastapi import APIRouter, Query, Response
from fastapi.responses import JSONResponse, PlainTextResponse

from sbx_studio.api.errors import conflict, not_found
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.logs import OperationLogs, check_operation_id
from sbx_studio.ops.models import Operation, OperationListResponse, OperationStatus
from sbx_studio.ops.repeat import RepeatRegistry
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError

# Ошибки реестра повтора, которым положен 409 с тем же телом (FR-OPS-05).
_REPEAT_CONFLICT_CODES = frozenset(
    {"operation.not_repeatable", "operation.repeat_confirm_required"}
)

DEFAULT_LOG_LIMIT = 1_000
MAX_LOG_LIMIT = 10_000  # страница журнала: больше интерфейс не запрашивает
MAX_LIST_LIMIT = 1_000


def _known_operation(engine: OperationEngine, op_id: str) -> bool:
    """Операция известна и идентификатор корректен: кривой id — 404, а не 500 (FR-OPS-01)."""
    try:
        check_operation_id(op_id)
    except ValueError:
        return False
    return engine.get(op_id) is not None


class RepeatBody(CamelModel):
    """Тело повтора операции: подтверждение имени для удаления песочницы."""

    confirm_name: str | None = None


def build_operation_router(
    engine: OperationEngine,
    logs: OperationLogs,
    repeats: RepeatRegistry | None = None,
) -> APIRouter:
    """Маршруты операций; зависимости переданы готовыми — логики в api нет."""
    router = APIRouter()
    registry = repeats if repeats is not None else RepeatRegistry()

    @router.get("/operations")
    async def list_operations(
        limit: Annotated[int, Query(ge=1, le=MAX_LIST_LIMIT)] = 50,
        status: OperationStatus | None = None,
    ) -> OperationListResponse:
        """Список операций, новые сверху (FR-OPS-01).

        `unreadable` — число нечитаемых записей истории, пропущенных при чтении.
        """
        return OperationListResponse(
            items=engine.list(limit=limit, status=status),
            unreadable=engine.unreadable_records(),
        )

    @router.get("/operations/{op_id}")
    async def get_operation(op_id: str) -> Operation:
        """Карточка операции; интерфейс следит за ней по событиям `op.updated`."""
        if not _known_operation(engine, op_id):
            raise not_found("operation.not_found", params={"id": op_id})
        operation = engine.get(op_id)
        if operation is None:  # pragma: no cover — проверено выше
            raise not_found("operation.not_found", params={"id": op_id})
        return operation

    @router.get("/operations/{op_id}/log")
    async def get_operation_log(
        op_id: str,
        from_line: Annotated[int, Query(alias="from", ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=MAX_LOG_LIMIT)] = DEFAULT_LOG_LIMIT,
        format: str = "json",  # noqa: A002 — имя параметра запроса зафиксировано контрактом
    ) -> Response:
        """Журнал с позиции: `LogPage` или сырой текст (FR-OPS-02).

        Чтение файла — в потоке: большой журнал не задерживает цикл событий;
        файл читается одним потоковым проходом с позиции `from` (10.9).
        """
        if not _known_operation(engine, op_id):
            raise not_found("operation.not_found", params={"id": op_id})
        if format == "text":
            text = await asyncio.to_thread(logs.read_text, op_id, from_line=from_line, limit=limit)
            return PlainTextResponse(content=text, media_type="text/plain; charset=utf-8")
        page = await asyncio.to_thread(logs.read, op_id, from_line=from_line, limit=limit)
        return JSONResponse(content=page.model_dump(mode="json", by_alias=True))

    @router.post("/operations/{op_id}/cancel")
    async def cancel_operation(op_id: str) -> Operation:
        """Отмена операции: статус `cancelling`, затем `interrupted` (FR-OPS-03).

        Повторная отмена уже `cancelling` операции идемпотентна — возвращается операция.
        """
        if not _known_operation(engine, op_id):
            raise not_found("operation.not_found", params={"id": op_id})
        operation = engine.cancel(op_id)
        if operation is None:
            raise conflict("operation.not_cancellable", params={"id": op_id})
        return operation

    @router.post("/operations/{op_id}/repeat", status_code=202, response_model=Operation)
    async def repeat_operation(op_id: str, request: RepeatBody | None = None) -> Operation:
        """Повтор операции с теми же параметрами (FR-OPS-05).

        Операции без параметров и типы вне реестра — 409 `operation.not_repeatable`;
        удаление песочницы без подтверждения имени — 409 `operation.repeat_confirm_required`.
        """
        if not _known_operation(engine, op_id):
            raise not_found("operation.not_found", params={"id": op_id})
        operation = engine.get(op_id)
        if operation is None:  # pragma: no cover — проверено выше
            raise not_found("operation.not_found", params={"id": op_id})
        confirm_name = request.confirm_name if request is not None else None
        try:
            result = registry.repeat(operation, confirm_name=confirm_name)
            if inspect.isawaitable(result):
                result = await result
        except CodeError as error:
            if error.body.code in _REPEAT_CONFLICT_CODES:
                raise conflict(
                    error.body.code,
                    params=dict(error.body.params),
                    technical=error.body.technical,
                    details=list(error.body.details),
                    hints=list(error.body.hints),
                ) from error
            raise
        return result

    return router
