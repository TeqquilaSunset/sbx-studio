"""Маршруты песочниц: список, карточка и порты (только чтение).

Тонкий слой над адаптером ``sbx``: вызовы CLI уходят в поток, модели адаптера
превращаются в модели API (camelCase). Роутер собирается без префикса; версию
добавляет корень композиции. Без клиента ``sbx`` (демо без записей) маршруты
отвечают 503 с кодом ``system.no_sbx``. Ошибка CLI доходит телом ошибки API с
выводом, подробностями и подсказками; отсутствие песочницы — 404
``sandbox.not_found``.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Sequence
from typing import cast

from fastapi import APIRouter
from pydantic import Field, JsonValue

from sbx_studio.api.errors import ApiError, not_found
from sbx_studio.api.library import translate_error
from sbx_studio.ops.models import Operation
from sbx_studio.sandboxes.service import CleanupPreview, SandboxService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import (
    PortMapping as PortMappingRecord,
)
from sbx_studio.sbx.models import (
    SandboxInfo as SandboxInfoRecord,
)
from sbx_studio.sbx.models import (
    SandboxSummary as SandboxSummaryRecord,
)
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError

MISSING_DETAIL_CODE = "cli.sandbox_not_found.cause"


class WorkspaceMount(CamelModel):
    """Дополнительная папка песочницы из ``sbx inspect``."""

    dir: str
    target: str
    read_only: bool


class HostMount(CamelModel):
    """Хостовая папка песочницы из ``sbx inspect``."""

    container_target: str
    host_path: str
    read_only: bool


class SandboxSummary(CamelModel):
    """Строка списка песочниц (``sbx ls --format json``)."""

    name: str
    id: str
    agent: str
    status: str
    last_used_at: str
    mounts: list[str]
    workspaces: list[str]
    created_at: str
    detached: bool
    cpus: int | None
    memory: str | None
    memory_mib: int | None


class SandboxInfo(CamelModel):
    """Подробности песочницы (``sbx inspect ИМЯ --format json``)."""

    id: str
    created_at: str
    name: str
    agent: str
    kits: list[str]
    state: str
    created_version: str
    uptime: str | None
    image: str
    image_digest: str
    cpus: int | None
    memory: str | None
    workspace: str
    additional_workspaces: list[WorkspaceMount]
    network: str
    network_policy: dict[str, JsonValue]
    proxy: dict[str, JsonValue]
    detached: bool
    mcp_gateway: str | None
    mcp_mode: str | None
    mcp_servers: list[str]
    runtime_mounts: list[str]
    sessions: int | None
    daemon_version: str
    daemon_uptime: str | None
    host_mounts: list[HostMount]
    working_dir: str
    effective_working_dir: str


class PortMapping(CamelModel):
    """Публикация порта песочницы (``sbx port ls ИМЯ --format json``)."""

    host_ip: str
    host_port: int
    sandbox_port: int
    protocol: str
    inactive: bool


class SandboxCleanupBody(CamelModel):
    """Тело POST /sandboxes/cleanup: выбранные имена песочниц (1…500)."""

    names: list[str] = Field(min_length=1, max_length=500)


def summary_out(record: SandboxSummaryRecord) -> SandboxSummary:
    """Модель адаптера → модель API списка."""
    return SandboxSummary.model_validate(record.model_dump(mode="json"))


def sandbox_summaries_json(records: Sequence[SandboxSummaryRecord]) -> list[JsonValue]:
    """Список песочниц в форме ответа API — для события ``sandbox.updated``."""
    return [
        cast(JsonValue, summary_out(record).model_dump(mode="json", by_alias=True))
        for record in records
    ]


def info_out(record: SandboxInfoRecord) -> SandboxInfo:
    """Модель адаптера → модель API карточки."""
    return SandboxInfo.model_validate(record.model_dump(mode="json"))


def port_out(record: PortMappingRecord) -> PortMapping:
    """Модель адаптера → модель API портов."""
    return PortMapping.model_validate(record.model_dump(mode="json"))


def _require_client(client: SbxApi | None) -> SbxApi:
    if client is None:
        raise ApiError(503, "system.no_sbx", technical="sbx client is unavailable")
    return client


def _is_sandbox_not_found(error: CodeError) -> bool:
    # В заглушке (демо-режим, записи) нет записи о песочнице, которой в ней
    # нет: это тоже «песочница не найдена», а не сбой окружения.
    if error.body.code == "sbx.demo_no_record":
        return True
    return any(detail.code == MISSING_DETAIL_CODE for detail in error.body.details)


def _raise_not_found(error: CodeError, name: str) -> None:
    """Ошибка CLI «песочницы нет» → 404 с сохранением вывода и подсказок."""
    body = error.body
    raise not_found(
        "sandbox.not_found",
        params={**body.params, "name": name},
        technical=body.technical,
        details=list(body.details),
        hints=list(body.hints),
        output=body.output,
    )


def _translate_service_error(error: CodeError) -> ApiError:
    if error.body.code == "system.no_sbx":
        return ApiError(
            503,
            "system.no_sbx",
            technical=error.body.technical or "sbx client is unavailable",
        )
    return translate_error(error)


def _call_service[T](action: Callable[[], T]) -> T:
    try:
        return action()
    except CodeError as error:
        raise _translate_service_error(error) from error


def build_sandboxes_router(
    client: SbxApi | None, service: SandboxService | None = None
) -> APIRouter:
    """Роутер песочниц; версию префиксом добавляет корень композиции.

    Маршруты очистки `/sandboxes/cleanup` объявлены раньше `/sandboxes/{name}`,
    чтобы слово `cleanup` не попало в параметр имени песочницы.
    """
    router = APIRouter()

    if service is not None:

        @router.get("/sandboxes/cleanup", response_model=CleanupPreview)
        async def cleanup_preview() -> CleanupPreview:
            """Остановленные песочницы для очистки; системная защищена."""
            return await asyncio.to_thread(_call_service, service.cleanup_preview)

        @router.post("/sandboxes/cleanup", status_code=202, response_model=Operation)
        async def submit_cleanup(request: SandboxCleanupBody) -> Operation:
            """Подать операцию `sandbox.cleanup` для выбранных песочниц."""
            return _call_service(lambda: service.submit_cleanup(request.names))

    @router.get("/sandboxes", response_model=list[SandboxSummary])
    async def list_sandboxes() -> list[SandboxSummary]:
        api = _require_client(client)
        records = await asyncio.to_thread(api.list_sandboxes)
        return [summary_out(record) for record in records]

    @router.get("/sandboxes/{name}", response_model=SandboxInfo)
    async def read_sandbox(name: str) -> SandboxInfo:
        api = _require_client(client)

        def read() -> SandboxInfo:
            try:
                record = api.inspect(name)
            except CodeError as error:
                if _is_sandbox_not_found(error):
                    _raise_not_found(error, name)
                raise
            return info_out(record)

        return await asyncio.to_thread(read)

    @router.get("/sandboxes/{name}/ports", response_model=list[PortMapping])
    async def read_sandbox_ports(name: str) -> list[PortMapping]:
        api = _require_client(client)

        def read() -> list[PortMapping]:
            try:
                records = api.list_ports(name)
            except CodeError as error:
                if _is_sandbox_not_found(error):
                    _raise_not_found(error, name)
                raise
            return [port_out(record) for record in records]

        return await asyncio.to_thread(read)

    return router


__all__ = [
    "HostMount",
    "PortMapping",
    "SandboxCleanupBody",
    "SandboxInfo",
    "SandboxSummary",
    "WorkspaceMount",
    "build_sandboxes_router",
    "info_out",
    "port_out",
    "sandbox_summaries_json",
    "summary_out",
]
