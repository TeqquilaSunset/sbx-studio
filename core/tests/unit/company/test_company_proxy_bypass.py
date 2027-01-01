"""Обход прокси для запросов самого приложения (T-3.14.17, 5.4, 10.83).

Проверяются выбор маршрута по списку настроек `proxyBypass` (точный хост,
суффиксы `*.domain`/`.domain`, CIDR), объединение с системным списком обхода,
чтение настройки из `settings.json` и применение через слушателя настроек.
"""

from __future__ import annotations

import json
import ssl
from collections.abc import Callable, Iterator
from pathlib import Path

import httpx
import pytest

from sbx_studio.app.proxy_settings import apply_proxy_bypass, listen_proxy_bypass
from sbx_studio.platform import http as http_module
from sbx_studio.platform.http import (
    ProxyRoutingTransport,
    configure_proxy_bypass,
    create_client,
    proxy_bypass_entries,
)
from sbx_studio.store.settings import Settings, SettingsStore

PROXIES = {"http": "http://proxy.local:8080", "https": "http://proxy.local:8080"}


@pytest.fixture(autouse=True)
def _reset_proxy_bypass() -> Iterator[None]:
    """Каждый тест начинает с пустого списка настроек и оставляет его пустым."""
    configure_proxy_bypass(())
    yield
    configure_proxy_bypass(())


def _bypass_of(client: httpx.AsyncClient) -> Callable[[str], bool] | None:
    transport = client._transport
    assert isinstance(transport, ProxyRoutingTransport)
    return transport._bypass


def _recording_factory(calls: list[str]) -> Callable[..., httpx.AsyncBaseTransport]:
    class Stub(httpx.AsyncBaseTransport):
        def __init__(self, **kwargs: object) -> None:
            self.label = "proxy" if "proxy" in kwargs else "direct"

        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            calls.append(f"{self.label} {request.url.host}")
            return httpx.Response(200)

        async def aclose(self) -> None:
            return None

    return Stub


@pytest.mark.parametrize(
    ("host", "expected"),
    [
        ("nexus.corp.example", True),
        ("NEXUS.CORP.EXAMPLE", True),
        ("api.corp.example", True),
        ("corp.example", True),
        ("other.corp.example.evil", False),
        ("svc.internal.example", True),
        ("deep.svc.internal.example", True),
        ("other.example", False),
        ("10.1.2.3", True),
        ("172.16.0.1", False),
        ("192.168.0.10", True),
        ("example.com", False),
    ],
)
async def test_bypass_list_selects_listed_hosts(host: str, expected: bool) -> None:
    client = create_client(
        proxies=PROXIES,
        bypass_entries=[
            "nexus.corp.example",
            "*.corp.example",
            ".internal.example",
            "10.0.0.0/8",
            "192.168.0.0/16",
        ],
    )
    try:
        bypass = _bypass_of(client)
        assert bypass is not None
        assert bypass(host) is expected
    finally:
        await client.aclose()


async def test_empty_list_keeps_previous_behaviour() -> None:
    client = create_client(proxies=PROXIES, bypass_entries=[])
    try:
        assert _bypass_of(client) is None
    finally:
        await client.aclose()


async def test_system_no_proxy_and_settings_list_are_merged() -> None:
    client = create_client(
        proxies={**PROXIES, "no": "system.local,10.0.0.0/8"},
        bypass_entries=["nexus.corp.example", "*.corp.example"],
    )
    try:
        bypass = _bypass_of(client)
        assert bypass is not None
        assert bypass("system.local") is True
        assert bypass("10.9.8.7") is True
        assert bypass("nexus.corp.example") is True
        assert bypass("api.corp.example") is True
        assert bypass("example.com") is False
    finally:
        await client.aclose()


async def test_configured_list_is_used_by_create_client() -> None:
    configure_proxy_bypass(["nexus.corp.example", "*.corp.example"])
    assert proxy_bypass_entries() == ("nexus.corp.example", "*.corp.example")
    client = create_client(proxies=PROXIES)
    try:
        bypass = _bypass_of(client)
        assert bypass is not None
        assert bypass("nexus.corp.example") is True
        assert bypass("api.corp.example") is True
        assert bypass("example.com") is False
    finally:
        await client.aclose()


async def test_routing_uses_bypass_entries_and_proxy_for_others() -> None:
    """Реальный маршрут транспорта: перечисленные хосты — напрямую, прочие — через прокси."""
    calls: list[str] = []
    bypass = http_module._combine_bypass(
        None, ["nexus.corp.example", "*.corp.example", "10.0.0.0/8"]
    )
    transport = ProxyRoutingTransport(
        PROXIES,
        bypass,
        verify=ssl.create_default_context(),
        transport_factory=_recording_factory(calls),
    )
    async with httpx.AsyncClient(transport=transport) as client:
        await client.get("https://nexus.corp.example/v2/")
        await client.get("https://api.corp.example/v2/")
        await client.get("http://10.1.2.3/v2/")
        await client.get("https://example.com/a")
    assert calls == [
        "direct nexus.corp.example",
        "direct api.corp.example",
        "direct 10.1.2.3",
        "proxy example.com",
    ]


def test_settings_file_proxy_bypass_is_read(tmp_path: Path) -> None:
    path = tmp_path / "settings.json"
    path.write_text(
        json.dumps(
            {"version": 1, "proxyBypass": ["nexus.corp.example", "*.corp.example"]},
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    store = SettingsStore(path)
    assert store.data.proxy_bypass == ["nexus.corp.example", "*.corp.example"]
    # Пустого поля в старом файле нет — список пуст.
    (tmp_path / "old.json").write_text(json.dumps({"version": 1}), encoding="utf-8")
    assert SettingsStore(tmp_path / "old.json").data.proxy_bypass == []


def test_listener_applies_settings_and_updates_on_change(tmp_path: Path) -> None:
    store = SettingsStore(tmp_path / "settings.json")
    listen_proxy_bypass(store)
    assert proxy_bypass_entries() == ()

    store.update(lambda settings: setattr(settings, "proxy_bypass", ["nexus.corp.example"]))
    assert proxy_bypass_entries() == ("nexus.corp.example",)

    store.update(lambda settings: setattr(settings, "proxy_bypass", []))
    assert proxy_bypass_entries() == ()


def test_apply_proxy_bypass_ignores_blank_entries() -> None:
    apply_proxy_bypass(Settings(proxy_bypass=[" ", "a.example", ""]))
    assert proxy_bypass_entries() == ("a.example",)
