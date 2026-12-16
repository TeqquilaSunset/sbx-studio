"""Порты песочниц: спецификация из тела, отмена и проверка доступности (T-2.5.7)."""

from __future__ import annotations

from pathlib import Path
from typing import cast

import httpx

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sandboxes.ports import (
    PortCheck,
    check_port,
    port_publish_spec,
    port_unpublish_spec,
)
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import PortMapping
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore


def test_publish_spec_always_binds_loopback() -> None:
    assert port_publish_spec(4096) == "127.0.0.1:4096:4096"
    assert port_publish_spec(4096, 14096) == "127.0.0.1:14096:4096"
    assert port_publish_spec(8080, protocol="udp") == "127.0.0.1:8080:8080/udp"
    assert port_publish_spec(4096, host_port=14096, protocol="tcp") == "127.0.0.1:14096:4096/tcp"


def test_unpublish_spec_from_listing() -> None:
    tcp4 = PortMapping(
        host_ip="127.0.0.1",
        host_port=14096,
        sandbox_port=4096,
        protocol="tcp4",
        inactive=False,
    )
    udp4 = tcp4.model_copy(update={"protocol": "udp4"})

    assert port_unpublish_spec(tcp4) == "127.0.0.1:14096:4096"
    assert port_unpublish_spec(udp4) == "127.0.0.1:14096:4096/udp4"


async def test_check_port_reports_http_response() -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(200, json={"ok": True})

    result = await check_port(14096, transport=httpx.MockTransport(handler))

    assert result == PortCheck(reachable=True, status_code=200, error=None)
    assert seen == ["http://127.0.0.1:14096/"]


async def test_check_port_keeps_status_code_of_error_response() -> None:
    transport = httpx.MockTransport(lambda request: httpx.Response(404))

    result = await check_port(14096, transport=transport)

    assert result.reachable is True
    assert result.status_code == 404
    assert result.error is None


async def test_check_port_reports_connection_failure() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    result = await check_port(14096, transport=httpx.MockTransport(handler))

    assert result.reachable is False
    assert result.status_code is None
    assert result.error == "ConnectError"


class _PortsClient:
    def __init__(self, ports: list[PortMapping] | None = None) -> None:
        self.ports = list(ports or [])
        self.publish_calls: list[tuple[str, str]] = []
        self.unpublish_calls: list[tuple[str, str]] = []

    def list_ports(self, name: str, *, on_output: object = None) -> list[PortMapping]:
        del name, on_output
        return [item.model_copy(deep=True) for item in self.ports]

    def publish_port(self, name: str, spec: str, *, on_output: object = None) -> list[PortMapping]:
        del on_output
        self.publish_calls.append((name, spec))
        return [item.model_copy(deep=True) for item in self.ports]

    def unpublish_port(
        self, name: str, spec: str, *, on_output: object = None
    ) -> list[PortMapping]:
        del on_output
        self.unpublish_calls.append((name, spec))
        return []


def _service(tmp_path: Path, client: _PortsClient) -> SandboxService:
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )
    return SandboxService(cast(SbxApi, client), engine, SettingsStore(tmp_path / "settings.json"))


def test_service_publish_builds_loopback_spec(tmp_path: Path) -> None:
    client = _PortsClient()
    service = _service(tmp_path, client)

    service.publish_port("demo", sandbox_port=4096, host_port=14096, protocol="tcp")

    assert client.publish_calls == [("demo", "127.0.0.1:14096:4096/tcp")]


def test_service_unpublish_finds_mapping_by_host_port(tmp_path: Path) -> None:
    mapping = PortMapping(
        host_ip="127.0.0.1",
        host_port=14096,
        sandbox_port=4096,
        protocol="tcp4",
        inactive=False,
    )
    client = _PortsClient([mapping])
    service = _service(tmp_path, client)

    service.unpublish_port("demo", 14096)

    assert client.unpublish_calls == [("demo", "127.0.0.1:14096:4096")]


def test_service_unpublish_missing_port_returns_current_list(tmp_path: Path) -> None:
    client = _PortsClient([])
    service = _service(tmp_path, client)

    assert service.unpublish_port("demo", 14096) == []
    assert client.unpublish_calls == []
