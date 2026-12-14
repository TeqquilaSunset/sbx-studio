"""Тесты фабрики HTTP-клиента ядра: прокси, доверие, сокрытие, отсутствие запросов при импорте."""

from __future__ import annotations

import logging
import ssl
from collections.abc import Callable
from functools import partial
from urllib.request import proxy_bypass

import httpx
import pytest
import respx
import truststore

from sbx_studio import __version__
from sbx_studio.platform import http as http_module
from sbx_studio.platform.http import (
    DEFAULT_TIMEOUT,
    ProxyRoutingTransport,
    bypass_from_list,
    create_client,
    proxy_urls,
)
from sbx_studio.shared.scrubber import SecretScrubber

SECRET = "super-secret-token-123456"
PROXIES = {"http": "http://proxy.local:8080", "https": "http://proxy.local:8080"}


def test_no_requests_or_clients_at_import() -> None:
    """NFR-SEC-11: при импорте модуля никаких клиентов и запросов не создаётся."""
    namespace = vars(http_module)
    instances = [
        value
        for value in namespace.values()
        if isinstance(value, (httpx.AsyncClient, httpx.Client))
    ]
    assert instances == []


def recording_transport(calls: list[str]) -> Callable[..., httpx.AsyncBaseTransport]:
    """Фабрика транспортов-заглушек: пишет, куда ушёл запрос, отвечает без сети."""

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
    ("host", "no_value", "expected"),
    [
        # окружение: запятая, ведущая точка — суффикс домена, сеть с маской
        ("localhost", "localhost, .local, 10.0.0.0/8", True),
        ("api.local", "localhost, .local, 10.0.0.0/8", True),
        ("10.1.2.3", "localhost, .local, 10.0.0.0/8", True),
        ("example.com", "localhost, .local, 10.0.0.0/8", False),
        # реестр Windows: точка с запятой, маски, <local> — имя без точки
        ("nexus", "localhost;127.*;10.*;<local>", True),
        ("127.0.0.1", "localhost;127.*;10.*;<local>", True),
        ("10.1.2.3", "localhost;127.*;10.*;<local>", True),
        ("172.16.0.1", "localhost;127.*;10.*;<local>", False),
        ("example.com", "localhost;127.*;10.*;<local>", False),
        ("node.corp.local", "localhost;127.*;10.*;<local>", False),
        # прочие формы записей
        ("nexus", "nexus:8083", True),
        ("example.com", "https://*.example.com", True),  # схема и поддомены с самим доменом
        ("api.example.com", "*.example.com", True),
        ("notexample.com", "*.example.com", False),
        ("192.168.1.5", "192.168.0.0/16", True),
        ("::1", "::1/128", True),
        ("8.8.8.8", "::1/128", False),
        ("8.8.8.8", "10.0.0.0/99", False),  # испорченная запись не мешает разбору
        ("example.com", "*", True),  # маска на всё: прокси не используется
        ("example.com", None, False),
        ("example.com", "", False),
    ],
)
def test_bypass_from_list(host: str, no_value: str | None, expected: bool) -> None:
    """Список исключений читается в обеих формах — окружения и реестра Windows."""
    assert bypass_from_list(host, no_value) is expected


def test_proxy_urls_skips_socks() -> None:
    """SOCKS без socksio не поддерживается: такая запись не попадает в клиент."""
    proxies = proxy_urls({"http": "socks4://proxy.local:1080", "https": "http://proxy.local:8080"})
    assert proxies == {"https": "http://proxy.local:8080"}


async def test_routing_bypasses_proxy_for_listed_hosts() -> None:
    """Запрос идёт через прокси, кроме хостов из списка обхода; решение — по хосту."""
    calls: list[str] = []
    bypass = partial(bypass_from_list, no_value="localhost;127.*;<local>")
    transport = ProxyRoutingTransport(PROXIES, bypass, transport_factory=recording_transport(calls))
    async with httpx.AsyncClient(transport=transport) as client:
        await client.get("https://example.com/a")
        await client.get("http://127.0.0.1:8083/v2/")
        await client.get("http://nexus/v2/")
        await client.get("https://example.org/b")
    assert calls == ["proxy example.com", "direct 127.0.0.1", "direct nexus", "proxy example.org"]


async def test_routing_without_bypass_list_always_uses_proxy() -> None:
    calls: list[str] = []
    transport = ProxyRoutingTransport(PROXIES, None, transport_factory=recording_transport(calls))
    async with httpx.AsyncClient(transport=transport) as client:
        await client.get("http://localhost/a")
    assert calls == ["proxy localhost"]


async def test_routing_scheme_without_proxy_goes_direct() -> None:
    """Прокси задан только для http: запрос по https идёт напрямую."""
    calls: list[str] = []
    transport = ProxyRoutingTransport(
        {"http": PROXIES["http"]}, transport_factory=recording_transport(calls)
    )
    async with httpx.AsyncClient(transport=transport) as client:
        await client.get("https://example.com/a")
        await client.get("http://example.com/a")
    assert calls == ["direct example.com", "proxy example.com"]


async def test_truststore_client_context_verifies_hostname() -> None:
    """NFR-CMP-06/NFR-SEC: контекст клиента проверяет имя и требует сертификат.

    `truststore.SSLContext()` без аргумента даёт PROTOCOL_TLS — без проверки
    имени; для клиента нужен PROTOCOL_TLS_CLIENT.
    """
    context = truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    assert context.check_hostname is True
    assert context.verify_mode == ssl.CERT_REQUIRED


async def test_create_client_uses_truststore_client_context(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Доверие — системное хранилище (truststore), контекст клиентский."""
    protocols: list[object] = []

    def fake_context(*args: object, **_kwargs: object) -> ssl.SSLContext:
        protocols.extend(args)
        return ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)

    monkeypatch.setattr(truststore, "SSLContext", fake_context)
    client = create_client(proxies=PROXIES)
    try:
        assert protocols == [ssl.PROTOCOL_TLS_CLIENT]
        assert isinstance(client._transport, ProxyRoutingTransport)
        assert client.timeout.connect == DEFAULT_TIMEOUT.connect
        assert client.headers["User-Agent"] == f"sbx-studio/{__version__}"
    finally:
        await client.aclose()


async def test_create_client_with_system_proxies_routes_by_os_rules(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Системные прокси: адреса из getproxies(), правила обхода — из proxy_bypass()."""
    monkeypatch.setattr(http_module, "getproxies_all", lambda: {"https": PROXIES["https"]})
    client = create_client()
    try:
        transport = client._transport
        assert isinstance(transport, ProxyRoutingTransport)
        assert transport._bypass is proxy_bypass
    finally:
        await client.aclose()


async def test_create_client_without_proxies_uses_default_transport() -> None:
    client = create_client(proxies={})
    try:
        assert type(client._transport) is httpx.AsyncHTTPTransport
    finally:
        await client.aclose()


@respx.mock
async def test_request_logs_are_scrubbed(caplog: pytest.LogCaptureFixture) -> None:
    """NFR-SEC-07: адрес проходит через SecretScrubber; значения заголовков не пишутся."""
    scrubber = SecretScrubber()
    scrubber.register(SECRET)
    route = respx.get("https://example.com/asset.tgz").respond(200, content=b"data")
    client = create_client(proxies={}, scrubber=scrubber)
    try:
        with caplog.at_level(logging.DEBUG, logger="sbx_studio.http"):
            response = await client.get(
                "https://example.com/asset.tgz",
                headers={"Authorization": f"Bearer {SECRET}", "X-Api-Key": "unregistered-value-42"},
            )
        assert response.status_code == 200
    finally:
        await client.aclose()
    assert route.calls.last.request.headers["user-agent"] == f"sbx-studio/{__version__}"
    assert "authorization" in caplog.text  # имена заголовков видны
    assert SECRET not in caplog.text
    assert "Bearer" not in caplog.text
    assert "unregistered-value-42" not in caplog.text
