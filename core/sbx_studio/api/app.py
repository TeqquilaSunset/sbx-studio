"""Каркас API: сборка FastAPI, промежуточные обработчики, маршруты, раздача интерфейса.

Маршруты других пакетов подключаются через `extra_routers` (раздел 10.2): так
позже подключаются шина событий, операции и библиотека. Тип состояния — протокол:
тип реализации живёт в корне композиции, api корень не импортирует.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Protocol

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, Response
from starlette.exceptions import HTTPException as StarletteHTTPException

from sbx_studio.api.auth import router as auth_router
from sbx_studio.api.errors import ApiError, error_response, install_error_handlers, not_found
from sbx_studio.api.security import (
    SecurityPolicy,
    SessionAuthenticator,
    install_security_middleware,
)
from sbx_studio.api.settings import router as settings_router
from sbx_studio.api.system import router as system_router
from sbx_studio.shared.problems import ErrorBody

UI_ENTRY = "index.html"


class AppRuntime(Protocol):
    """Что каркасу API нужно от состояния службы; реализация — `app/state.py`.

    Члены — свойства только для чтения: реализация знает свои типы точнее.
    """

    @property
    def version(self) -> str: ...

    @property
    def policy(self) -> SecurityPolicy: ...

    @property
    def auth(self) -> SessionAuthenticator: ...

    @property
    def webui_dir(self) -> Path: ...


def create_app(state: AppRuntime, *, extra_routers: Sequence[object] = ()) -> FastAPI:
    """Собирает каркас API; маршруты других пакетов передаются готовыми.

    Порядок: auth, system, settings, затем `extra_routers` — так позже подключаются
    `build_events_router`, `build_operation_router`, `build_library_router`,
    `build_network_router`, `build_images_router`.
    """
    app = FastAPI(
        title="sbx-studio",
        version=state.version,
        # Документация Swagger не раздаётся: она рисует инлайн-скрипты, CSP их не пускает.
        docs_url=None,
        redoc_url=None,
        openapi_url="/api/v1/openapi.json",
    )
    app.state.sbx_studio = state
    install_error_handlers(app)
    _install_http_exception_handler(app)
    install_security_middleware(app, policy=state.policy, auth=state.auth)

    app.include_router(auth_router)
    app.include_router(system_router)
    app.include_router(settings_router)
    for router in extra_routers:
        app.include_router(router)  # type: ignore[arg-type]
    _install_ui_routes(app)
    return app


def _install_http_exception_handler(app: FastAPI) -> None:
    # Необработанные маршруты и методы получают тот же конверт ошибки, что и всё остальное.
    @app.exception_handler(StarletteHTTPException)
    async def _http_exception(request: Request, error: StarletteHTTPException) -> Response:
        code = {404: "system.not_found", 405: "request.method_not_allowed"}.get(
            error.status_code, "request.failed"
        )
        return error_response(error.status_code, ErrorBody(code=code, technical=str(error.detail)))


def _install_ui_routes(app: FastAPI) -> None:
    @app.get("/{path:path}", include_in_schema=False)
    async def serve_ui(path: str) -> Response:
        state: AppRuntime = app.state.sbx_studio
        if path == "api" or path.startswith("api/"):
            # Неизвестные API-пути отвечают конвертом ошибки, а не страницей интерфейса.
            raise not_found("system.not_found", technical=f"no route for /{path}")
        entry = state.webui_dir / UI_ENTRY
        if not entry.is_file():
            raise ApiError(
                503,
                "system.ui_missing",
                technical="webui build is not installed into sbx_studio/webui",
            )
        candidate = (state.webui_dir / path).resolve() if path else entry
        root = state.webui_dir.resolve()
        if candidate.is_file() and candidate.is_relative_to(root):
            return FileResponse(candidate)
        # Маршруты интерфейса без расширений отдают index.html (одностраничное приложение).
        return FileResponse(entry)
