"""Ошибки API: объект с кодом, параметрами и подробностями вместо готового текста (раздел 10.9)."""

from __future__ import annotations

import logging
from collections.abc import Collection
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import JsonValue
from starlette.exceptions import HTTPException as StarletteHTTPException

from sbx_studio.shared.problems import CodeError, ErrorBody, Issue

_logger = logging.getLogger(__name__)

# Коды для ответов самого сервера, у которых своего кода нет.
_HTTP_CODES = {404: "request.not_found", 405: "request.method_not_allowed"}


class ApiError(Exception):
    """Ошибка запроса с телом по разделу 10.9; текст для пользователя собирает интерфейс."""

    def __init__(
        self,
        status: int,
        code: str,
        *,
        params: dict[str, JsonValue] | None = None,
        technical: str = "",
        details: list[Issue] | None = None,
        hints: list[str] | None = None,
        output: str = "",
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(technical or code)
        self.status = status
        self.body = ErrorBody(
            code=code,
            params=params or {},
            technical=technical,
            details=details or [],
            hints=hints or [],
            output=output,
        )
        self.headers = headers or {}


def bad_request(code: str, **kwargs: Any) -> ApiError:
    return ApiError(400, code, **kwargs)


def unauthorized(code: str, **kwargs: Any) -> ApiError:
    return ApiError(401, code, **kwargs)


def forbidden(code: str, **kwargs: Any) -> ApiError:
    return ApiError(403, code, **kwargs)


def not_found(code: str, **kwargs: Any) -> ApiError:
    return ApiError(404, code, **kwargs)


def conflict(code: str, **kwargs: Any) -> ApiError:
    return ApiError(409, code, **kwargs)


def from_service(
    error: CodeError,
    *,
    validation: Collection[str] = frozenset(),
    not_found: Collection[str] = frozenset(),
    conflict: Collection[str] = frozenset(),
) -> ApiError:
    """Ошибка службы — в ответ API: группы кодов дают свой статус, остальные — 503.

    Тело переносится целиком: параметры, подробности, подсказки и вывод CLI.
    """
    code = error.body.code
    if code in validation:
        status = 400
    elif code in not_found:
        status = 404
    elif code in conflict:
        status = 409
    else:
        status = 503
    return ApiError(
        status,
        error.body.code,
        params=dict(error.body.params),
        technical=error.body.technical,
        details=list(error.body.details),
        hints=list(error.body.hints),
        output=error.body.output,
    )


def error_response(
    status: int, body: ErrorBody, headers: dict[str, str] | None = None
) -> JSONResponse:
    return JSONResponse(
        status_code=status,
        content={"error": body.model_dump(mode="json", by_alias=True)},
        headers=headers,
    )


def install_error_handlers(app: FastAPI) -> None:
    """Единый вид ошибок: ошибки API и сервера, ошибки проверки запроса, непойманные исключения."""

    @app.exception_handler(ApiError)
    async def _api_error(request: Request, error: ApiError) -> JSONResponse:
        return error_response(error.status, error.body, error.headers)

    @app.exception_handler(StarletteHTTPException)
    async def _http_error(request: Request, error: StarletteHTTPException) -> JSONResponse:
        # Ответы самого сервера (нет маршрута, метод не тот) — в том же виде, что и ошибки API.
        code = _HTTP_CODES.get(error.status_code, "request.http_error")
        body = ErrorBody(code=code, params={"status": error.status_code}, technical=error.detail)
        headers = dict(error.headers) if error.headers else None
        return error_response(error.status_code, body, headers)

    @app.exception_handler(CodeError)
    async def _code_error(request: Request, error: CodeError) -> JSONResponse:
        # Ошибка службы без HTTP-статуса — конфликт состояния (файл изменился вне приложения).
        return error_response(409, error.body)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, error: RequestValidationError) -> JSONResponse:
        details = []
        for item in error.errors():
            location = [str(part) for part in item.get("loc", ()) if part != "body"]
            details.append(
                Issue(
                    key=".".join(location) if location else None,
                    code="request.invalid_field",
                    params={
                        "reason": item.get("type", "invalid"),
                        "message": str(item.get("msg", "")),
                    },
                )
            )
        body = ErrorBody(
            code="request.invalid", technical="request validation failed", details=details
        )
        return error_response(400, body)

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, error: Exception) -> JSONResponse:
        # Текст исключения — только в журнал ядра, не в ответ.
        _logger.exception("unhandled error on %s %s", request.method, request.url.path)
        body = ErrorBody(code="internal.error", technical=type(error).__name__)
        return error_response(500, body)
