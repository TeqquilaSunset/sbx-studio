"""Маршруты пакета «Сеть»: хосты образа, правила песочницы, журнал, политика.

Тонкий слой над службами пакета ``network``: вызовы CLI уходят в поток
(``asyncio.to_thread``), модели отдаются в camelCase. Без клиента ``sbx`` все
маршруты отвечают 503 ``system.no_sbx``. Бизнес-логики здесь нет.
"""

from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Query
from pydantic import Field, field_validator

from sbx_studio.api.errors import ApiError
from sbx_studio.api.library import call_service
from sbx_studio.diagnostics.health import HealthService
from sbx_studio.diagnostics.policy_mode import (
    NOT_INITIALIZED,
    POLICY_MODES,
    UNKNOWN,
    policy_mode_from_message,
)
from sbx_studio.library.service import LibraryService
from sbx_studio.network.hosts import HostEntry, effective_hosts
from sbx_studio.network.journal import PolicyLogView, blocked_log
from sbx_studio.network.operations import PolicyRuleService, RuleDecision
from sbx_studio.network.rules import RuleView, sandbox_rules
from sbx_studio.ops.models import Operation
from sbx_studio.render.ports import GroupSource, ProviderSource
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import SettingsStore

DEFAULT_LOG_LIMIT = 200
MAX_LOG_LIMIT = 1_000
GLOBAL_POLICY_CHECK_ID = "global-network-policy"
GLOBAL_POLICY_SOURCE = "diagnose"
_KNOWN_MODES = (*POLICY_MODES, NOT_INITIALIZED)


class RuleCreateRequest(CamelModel):
    """Тело POST правил песочницы: решение и список ресурсов."""

    decision: RuleDecision
    resources: list[str] = Field(min_length=1)

    @field_validator("resources")
    @classmethod
    def _clean_resources(cls, values: list[str]) -> list[str]:
        cleaned = [value.strip() for value in values if value.strip()]
        if not cleaned:
            raise ValueError("resources must contain non-empty entries")
        return cleaned


class GlobalPolicyView(CamelModel):
    """Режим глобальной политики по отчёту ``sbx diagnose``."""

    mode: str
    source: str


def _require_client(client: SbxApi | None) -> SbxApi:
    if client is None:
        raise ApiError(503, "system.no_sbx", technical="sbx client is unavailable")
    return client


def global_policy_from_diagnose(health: HealthService) -> GlobalPolicyView:
    """Режим из проверки ``global-network-policy`` отчёта ``diagnose`` (кеш «Доктора»).

    Разбор сообщения — общий с мастером первого запуска: инициализированный
    режим, ``not_initialized`` без политики; нераспознанный текст — ``unknown``.
    """
    report = health.diagnose()
    check = next((item for item in report.checks if item.id == GLOBAL_POLICY_CHECK_ID), None)
    if check is None:
        return GlobalPolicyView(mode=UNKNOWN, source=GLOBAL_POLICY_SOURCE)
    mode = policy_mode_from_message(check.message)
    if mode not in _KNOWN_MODES:
        mode = UNKNOWN
    return GlobalPolicyView(mode=mode, source=GLOBAL_POLICY_SOURCE)


def build_network_rules_router(
    *,
    client: SbxApi | None,
    service: PolicyRuleService,
    library: LibraryService,
    settings: SettingsStore,
    health: HealthService | None,
) -> APIRouter:
    """Роутер сети; префикс версии добавляет корень композиции."""
    router = APIRouter()

    @router.get("/images/{image_id}/hosts", response_model=list[HostEntry])
    async def read_image_hosts(image_id: str) -> list[HostEntry]:
        # Хосты считаются из библиотеки и каталога — без команд CLI: маршрут
        # работает и без `sbx` (ограниченный режим, FR-GEN-10).
        def read() -> list[HostEntry]:
            bound = library.current()
            image = bound.read_document("image", image_id).model
            group_ids = list(image.network.groups)
            provider: ProviderSource | None = None
            if image.provider:
                provider_model = bound.read_document("provider", image.provider).model
                provider = ProviderSource(image.provider, provider_model)
                for group_id in provider_model.network.groups:
                    if group_id not in group_ids:
                        group_ids.append(group_id)
            groups = [
                GroupSource(group_id, bound.read_document("group", group_id).model)
                for group_id in group_ids
            ]
            return effective_hosts(image, groups, provider=provider)

        return await asyncio.to_thread(call_service, read)

    @router.get("/sandboxes/{name}/rules", response_model=list[RuleView])
    async def read_sandbox_rules(name: str) -> list[RuleView]:
        api = _require_client(client)

        def read() -> list[RuleView]:
            return sandbox_rules(api.policy_list(), name)

        return await asyncio.to_thread(read)

    @router.post("/sandboxes/{name}/rules", status_code=202, response_model=Operation)
    async def create_sandbox_rule(name: str, request: RuleCreateRequest) -> Operation:
        _require_client(client)
        return service.submit_rule(
            sandbox=name, decision=request.decision, resources=request.resources
        )

    @router.delete("/sandboxes/{name}/rules/{rule_id}", status_code=202, response_model=Operation)
    async def remove_sandbox_rule(name: str, rule_id: str) -> Operation:
        _require_client(client)
        return service.submit_remove(sandbox=name, rule_id=rule_id)

    @router.get("/network/log", response_model=PolicyLogView)
    async def read_network_log(
        sandbox: str | None = None,
        limit: Annotated[int, Query(ge=1, le=MAX_LOG_LIMIT)] = DEFAULT_LOG_LIMIT,
        show_hidden: Annotated[bool, Query(alias="showHidden")] = False,
    ) -> PolicyLogView:
        api = _require_client(client)
        hidden = list(settings.data.hidden_hosts)

        def read() -> PolicyLogView:
            return blocked_log(api, sandbox or None, limit, hidden, show_hidden=show_hidden)

        return await asyncio.to_thread(read)

    @router.get("/network/policy", response_model=GlobalPolicyView)
    async def read_global_policy() -> GlobalPolicyView:
        _require_client(client)
        if health is None:
            raise ApiError(
                503,
                "diagnose.unavailable",
                technical="health service is not available",
            )
        try:
            return await asyncio.to_thread(global_policy_from_diagnose, health)
        except CodeError as error:
            raise ApiError(
                503,
                "diagnose.unavailable",
                technical=error.body.technical or error.body.code,
            ) from error

    return router


__all__ = [
    "DEFAULT_LOG_LIMIT",
    "MAX_LOG_LIMIT",
    "GlobalPolicyView",
    "RuleCreateRequest",
    "build_network_rules_router",
    "global_policy_from_diagnose",
]
