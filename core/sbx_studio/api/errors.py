"""Ошибки API: объект с кодом, параметрами и подробностями вместо готового текста (раздел 10.9)."""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import JsonValue

from sbx_studio.shared.problems import CodeError, ErrorBody, Issue

_logger = logging.getLogger(__name__)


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


def error_response(
    status: int, body: ErrorBody, headers: dict[str, str] | None = None
) -> JSONResponse:
    return JSONResponse(
        status_code=status,
        content={"error": body.model_dump(mode="json", by_alias=True)},
        headers=headers,
    )


def install_error_handlers(app: FastAPI) -> None:
    """Единый вид ошибок: ошибки API, ошибки проверки запроса, непойманные исключения."""

    @app.exception_handler(ApiError)
    async def _api_error(request: Request, error: ApiError) -> JSONResponse:
        return error_response(error.status, error.body, error.headers)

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
