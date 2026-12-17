"""Маршруты действий с песочницами и портов (T-2.5.3/5/7).

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции.
Создание, запуск, остановка, перезапуск и удаление — операции (``202`` с
объектом ``Operation``); без клиента ``sbx`` — 503 ``system.no_sbx``.
Публикация и отмена портов — синхронные вызовы CLI (доли секунды), поэтому
операциями не делаются: маршрут уводит вызов в поток и возвращает список
публикаций. Проверка доступности — запрос ядра к ``http://127.0.0.1:<порт>/``
без системного прокси, таймаут 3 с.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Literal

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.errors import ApiError
from sbx_studio.api.sandboxes import PortMapping, port_out
from sbx_studio.ops.models import Operation
from sbx_studio.sandboxes import ports as sandbox_ports
from sbx_studio.sandboxes.ports import PortCheck
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError


class SandboxCreateRequest(CamelModel):
    """Тело POST /sandboxes: источник, имя, папки, ресурсы, переменные, порты."""

    name: str
    template: str | None = None
    # default_factory не попадает в схему как значение по умолчанию, поэтому
    # необязательные поля остаются необязательными в типах клиента.
    agent: str = Field(default_factory=lambda: "shell")
    workspaces: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    cpus: int | None = None
    memory: str | None = None
    publish: list[str] = Field(default_factory=list)
    skills: Literal["off", "readonly", "readwrite"] | None = None


class SandboxRemoveRequest(CamelModel):
    """Тело POST /sandboxes/{name}/remove: подтверждение имени и признак силы."""

    confirm_name: str | None = None
    force: bool = Field(default_factory=lambda: False)


class SandboxStopRequest(CamelModel):
    """Тело POST /sandboxes/{name}/stop: перезапуск вместо простой остановки."""

    restart: bool = Field(default_factory=lambda: False)


class SandboxPortRequest(CamelModel):
    """Тело POST /sandboxes/{name}/ports: порт песочницы, порт хоста и протокол."""

    sandbox_port: int = Field(ge=1, le=65535)
    host_port: int | None = Field(default=None, ge=1, le=65535)
    protocol: Literal["tcp", "udp"] | None = None


def _translate(error: CodeError) -> ApiError:
    """Ошибка службы/CLI → тело ошибки API; отсутствие клиента — 503."""
    if error.body.code == "system.no_sbx":
        return ApiError(
            503,
            "system.no_sbx",
            technical=error.body.technical or "sbx client is unavailable",
        )
    return ApiError(
        409,
        error.body.code,
        params=dict(error.body.params),
        technical=error.body.technical,
        details=list(error.body.details),
        hints=list(error.body.hints),
        output=error.body.output,
    )


def _submit(action: Callable[[], Operation]) -> Operation:
    try:
        return action()
    except CodeError as error:
        raise _translate(error) from error


def _call[T](action: Callable[[], T]) -> T:
    try:
        return action()
    except CodeError as error:
        raise _translate(error) from error


def build_sandbox_actions_router(service: SandboxService) -> APIRouter:
    """Роутер действий и портов; зависимости готовые — логики в api нет."""
    router = APIRouter()

    @router.post("/sandboxes", status_code=202, response_model=Operation)
    async def create_sandbox(request: SandboxCreateRequest) -> Operation:
        """Подать операцию создания песочницы (``sandbox.create``)."""
        return _submit(
            lambda: service.submit_create(
                request.name,
                template=request.template,
                agent=request.agent,
                workspaces=request.workspaces,
                env=request.env,
                cpus=request.cpus,
                memory=request.memory,
                publish=request.publish,
                skills=request.skills,
            )
        )

    @router.post("/sandboxes/{name}/start", status_code=202, response_model=Operation)
    async def start_sandbox(name: str) -> Operation:
        """Подать операцию запуска песочницы (``sandbox.start``)."""
        return _submit(lambda: service.submit_start(name))

    @router.post("/sandboxes/{name}/stop", status_code=202, response_model=Operation)
    async def stop_sandbox(name: str, request: SandboxStopRequest | None = None) -> Operation:
        """Подать операцию остановки песочницы (``sandbox.stop``)."""
        restart = bool(request.restart) if request is not None else False
        return _submit(lambda: service.submit_stop(name, restart=restart))

    @router.post("/sandboxes/{name}/restart", status_code=202, response_model=Operation)
    async def restart_sandbox(name: str) -> Operation:
        """Подать операцию перезапуска песочницы (``sandbox.stop`` с restart)."""
        return _submit(lambda: service.submit_restart(name))

    @router.post("/sandboxes/{name}/remove", status_code=202, response_model=Operation)
    async def remove_sandbox(name: str, request: SandboxRemoveRequest | None = None) -> Operation:
        """Подать операцию удаления песочницы (``sandbox.remove``)."""
        body = request or SandboxRemoveRequest()
        return _submit(
            lambda: service.submit_remove(name, confirm_name=body.confirm_name, force=body.force)
        )

    @router.post("/sandboxes/{name}/ports", response_model=list[PortMapping])
    async def publish_sandbox_port(name: str, request: SandboxPortRequest) -> list[PortMapping]:
        """Опубликовать порт на 127.0.0.1; ошибка CLI — телом ErrorBody."""
        records = await asyncio.to_thread(
            _call,
            lambda: service.publish_port(
                name,
                sandbox_port=request.sandbox_port,
                host_port=request.host_port,
                protocol=request.protocol,
            ),
        )
        return [port_out(record) for record in records]

    @router.delete("/sandboxes/{name}/ports/{host_port}", response_model=list[PortMapping])
    async def unpublish_sandbox_port(name: str, host_port: int) -> list[PortMapping]:
        """Отменить публикацию порта хоста; возвращает оставшиеся публикации."""
        records = await asyncio.to_thread(_call, lambda: service.unpublish_port(name, host_port))
        return [port_out(record) for record in records]

    @router.get("/sandboxes/{name}/ports/{host_port}/check", response_model=PortCheck)
    async def check_sandbox_port(name: str, host_port: int) -> PortCheck:
        """Проверить доступность ``http://127.0.0.1:<host_port>/`` (таймаут 3 с)."""
        _call(service.require_client)
        del name  # песочница нужна только для проверки наличия клиента sbx
        return await sandbox_ports.check_port(host_port)

    return router


__all__ = [
    "PortCheck",
    "SandboxCreateRequest",
    "SandboxPortRequest",
    "SandboxRemoveRequest",
    "SandboxStopRequest",
    "build_sandbox_actions_router",
]
