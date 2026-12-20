"""Сборка части «MCP-серверы»: службы и роутер (FR-MCP-01…06, SC-27).

Корень композиции вызывает ``build_mcp_part(client, engine=…)`` и подключает
роутер с префиксом версии. Без клиента ``sbx`` роутер отвечает 503
``system.no_sbx``.
"""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.mcp import build_mcp_router
from sbx_studio.mcp.oauth import DemoMcpOauthSource, McpOauthSource, SbxMcpOauthSource
from sbx_studio.mcp.service import McpOAuthService, McpService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.sbx.client import SbxApi, SbxClient


@dataclass
class McpPart:
    """Часть «MCP-серверы»: службы и общий роутер для каркаса API."""

    service: McpService
    oauth: McpOAuthService
    router: APIRouter


def build_mcp_part(client: SbxApi | None, *, engine: OperationEngine) -> McpPart:
    """Собирает службы MCP-серверов и роутер поверх адаптера ``sbx``."""
    oauth_source: McpOauthSource | None
    if isinstance(client, SbxClient):
        oauth_source = SbxMcpOauthSource(executable=client.prefix())
    elif client is not None:
        # Подделка (демо-режим): настоящий процесс не запускается.
        oauth_source = DemoMcpOauthSource()
    else:
        oauth_source = None
    service = McpService(client=client, engine=engine)
    oauth = McpOAuthService(client=client, engine=engine, oauth_source=oauth_source)
    return McpPart(service=service, oauth=oauth, router=build_mcp_router(service, oauth))


__all__ = ["McpPart", "build_mcp_part"]
