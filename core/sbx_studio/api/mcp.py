"""Маршруты MCP-серверов: `/api/v1/mcp/servers` (FR-MCP-01…06, SC-27).

Тонкий слой без бизнес-логики: чтения уходят в поток (``asyncio.to_thread``),
меняющие действия подаются операциями (202). Ошибки службы переводятся в
``ApiError``: проверка запроса — 400, сервер не найден — 404, песочница не
работает и авторизация уже идёт — 409, без клиента ``sbx`` — 503.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter

from sbx_studio.api.errors import ApiError, from_service
from sbx_studio.mcp.service import (
    CONFLICT_CODES,
    NOT_FOUND_CODES,
    VALIDATION_CODES,
    McpAuthBody,
    McpAuthStatusView,
    McpControl,
    McpOAuthControl,
    McpSandboxBody,
    McpServerBody,
    McpServerDetailView,
    McpServerView,
)
from sbx_studio.ops.models import Operation
from sbx_studio.shared.problems import CodeError


def _from_service(error: CodeError) -> ApiError:
    """Ошибка службы — ответ API: 400 проверка, 404 нет сервера, 409 конфликт, иначе 503."""
    return from_service(
        error,
        validation=VALIDATION_CODES,
        not_found=NOT_FOUND_CODES,
        conflict=CONFLICT_CODES,
    )


def build_mcp_router(service: McpControl, oauth: McpOAuthControl) -> APIRouter:
    """Роутер MCP-серверов; префикс версии добавляет корень композиции."""
    router = APIRouter(tags=["mcp"])

    @router.get("/mcp/servers", response_model=list[McpServerView])
    async def list_servers() -> list[McpServerView]:
        """Список регистраций: имя, вид, адрес или команда, состояние авторизации."""
        try:
            return await asyncio.to_thread(service.list)
        except CodeError as error:
            raise _from_service(error) from error

    @router.get("/mcp/servers/{name}", response_model=McpServerDetailView)
    async def read_server(name: str, sandbox: str | None = None) -> McpServerDetailView:
        """Карточка сервера; ``sandbox`` выбирает владельца при общем имени."""
        try:
            return await asyncio.to_thread(service.detail, name, sandbox or None)
        except CodeError as error:
            raise _from_service(error) from error

    @router.post("/mcp/servers", status_code=202, response_model=Operation)
    async def add_server(body: McpServerBody) -> Operation:
        """Операция `mcp.add`: регистрация по адресу или команде, без запуска OAuth."""
        try:
            return service.submit_add(body)
        except CodeError as error:
            raise _from_service(error) from error

    @router.delete("/mcp/servers/{name}", status_code=202, response_model=Operation)
    async def remove_server(name: str) -> Operation:
        """Операция `mcp.remove`: регистрация и сохранённая авторизация."""
        try:
            return service.submit_remove(name)
        except CodeError as error:
            raise _from_service(error) from error

    @router.post("/mcp/servers/{name}/load", status_code=202, response_model=Operation)
    async def load_server(name: str, body: McpSandboxBody) -> Operation:
        """Операция `mcp.load`: подключить сервер к шлюзу песочницы."""
        try:
            return service.submit_load(name, body.sandbox)
        except CodeError as error:
            raise _from_service(error) from error

    @router.post("/mcp/servers/{name}/unload", status_code=202, response_model=Operation)
    async def unload_server(name: str, body: McpSandboxBody) -> Operation:
        """Операция `mcp.unload`: отключить сервер от работающей песочницы."""
        try:
            return service.submit_unload(name, body.sandbox)
        except CodeError as error:
            raise _from_service(error) from error

    @router.get("/mcp/servers/{name}/auth", response_model=McpAuthStatusView)
    async def read_auth(name: str) -> McpAuthStatusView:
        """Состояние авторизации OAuth без запуска потока."""
        try:
            return await asyncio.to_thread(oauth.status, name)
        except CodeError as error:
            raise _from_service(error) from error

    @router.post("/mcp/servers/{name}/auth", status_code=202, response_model=Operation)
    async def start_auth(name: str, body: McpAuthBody) -> Operation:
        """Операция `mcp.auth`: авторизация или переавторизация в псевдотерминале."""
        try:
            return await oauth.submit_auth(name, body.scopes, body.no_scope)
        except CodeError as error:
            raise _from_service(error) from error

    @router.delete("/mcp/servers/{name}/auth", status_code=202, response_model=Operation)
    async def remove_auth(name: str) -> Operation:
        """Операция `mcp.auth_remove`: удалить сохранённую авторизацию."""
        try:
            return oauth.submit_remove(name)
        except CodeError as error:
            raise _from_service(error) from error

    return router


__all__ = ["build_mcp_router"]
