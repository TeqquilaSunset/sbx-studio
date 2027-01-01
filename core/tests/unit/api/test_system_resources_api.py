"""Маршрут `GET /api/v1/system/resources`: ресурсы машины и занятость (T-3.14.13)."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from sbx_studio.api.security import BOOTSTRAP_HEADER, STATE_HEADER, STATE_HEADER_VALUE
from sbx_studio.app.composition import compose
from sbx_studio.app.state import AppState
from sbx_studio.sandboxes.resources import (
    MachineResources,
    SystemResources,
    UsedResources,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore

BOOTSTRAP = "b" * 43
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


class FakeResources:
    """Провайдер ресурсов для маршрута."""

    def __init__(self, result: SystemResources) -> None:
        self.result = result
        self.calls = 0

    def resources(self) -> SystemResources:
        self.calls += 1
        return self.result


def _session(client: TestClient) -> None:
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    response = client.post("/api/v1/auth/session", json={"ticket": ticket}, headers=STATE_HEADERS)
    assert response.status_code == 204


def test_resources_route_returns_machine_and_used(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    provider = FakeResources(
        SystemResources(
            machine=MachineResources(cpus=8, memory_bytes=17_179_869_184),
            used=UsedResources(cpus=4, memory_bytes=4_294_967_296, sandboxes=1),
        )
    )
    state.system_resources = provider
    client = make_client(state)
    _session(client)

    response = client.get("/api/v1/system/resources")

    assert response.status_code == 200
    assert response.json() == {
        "machine": {"cpus": 8, "memoryBytes": 17_179_869_184},
        "used": {"cpus": 4, "memoryBytes": 4_294_967_296, "sandboxes": 1},
    }
    assert provider.calls == 1


def test_resources_route_without_sbx_service_keeps_machine(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    provider = FakeResources(
        SystemResources(
            machine=MachineResources(cpus=4, memory_bytes=8_589_934_592),
            used=None,
        )
    )
    state.system_resources = provider
    client = make_client(state)
    _session(client)

    response = client.get("/api/v1/system/resources")

    assert response.status_code == 200
    assert response.json() == {
        "machine": {"cpus": 4, "memoryBytes": 8_589_934_592},
        "used": None,
    }


def test_resources_route_without_provider_is_no_sbx(
    make_state: Callable[..., AppState], make_client: Callable[..., TestClient]
) -> None:
    state = make_state()
    client = make_client(state)
    _session(client)

    response = client.get("/api/v1/system/resources")

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "system.no_sbx"


def test_composition_wires_resources_service(
    make_state: Callable[..., AppState],
) -> None:
    state = make_state()
    compose(state, sbx_api=FakeSbx(RecordStore(FIXTURES)), network_ports=False)

    assert state.system_resources is not None
    result: Any = state.system_resources.resources()
    assert result.machine.cpus >= 0
    assert result.machine.memory_bytes is None or result.machine.memory_bytes > 0
    # В записи ls.json обе песочницы остановлены: занятость — ноль работающих.
    assert result.used == UsedResources(cpus=0, memory_bytes=0, sandboxes=0)
