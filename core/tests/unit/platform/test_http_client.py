"""Тесты фабрики HTTP-клиента ядра: прокси, доверие, сокрытие, отсутствие запросов при импорте."""

from __future__ import annotations

import logging
import ssl
from collections.abc import Callable
from functools import partial
from pathlib import Path
from typing import Any, cast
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
    is_loopback,
    proxy_urls,
    trust_context,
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


def recording_transport(
    calls: list[str], contexts: list[object] | None = None
) -> Callable[..., httpx.AsyncBaseTransport]:
    """Фабрика транспортов-заглушек: пишет, куда ушёл запрос, отвечает без сети."""

    class Stub(httpx.AsyncBaseTransport):
        def __init__(self, **kwargs: object) -> None:
            self.label = "proxy" if "proxy" in kwargs else "direct"
            if contexts is not None:
                contexts.append(kwargs.get("verify"))

        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            calls.append(f"{self.label} {request.url.host}")
            return httpx.Response(200)

        async def aclose(self) -> None:
            return None

    return Stub


def routing_transport(
    calls: list[str],
    proxies: dict[str, str] | None = None,
    bypass: Callable[[str], bool] | None = None,
) -> ProxyRoutingTransport:
    return ProxyRoutingTransport(
        proxies if proxies is not None else PROXIES,
        bypass,
        verify=ssl.create_default_context(),
        transport_factory=recording_transport(calls),
    )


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


def test_proxy_urls_skips_socks_and_adds_scheme() -> None:
    """SOCKS без socksio не поддерживается; адрес без схемы — HTTP-прокси, как у urllib."""
    proxies = proxy_urls({"http": "socks4://proxy.local:1080", "https": "proxy.corp:8080"})
    assert proxies == {"https": "http://proxy.corp:8080"}


@pytest.mark.parametrize(
    "host", ["localhost", "127.0.0.1", "127.10.20.30", "::1", "[::1]", "LOCALHOST"]
)
def test_is_loopback(host: str) -> None:
    assert is_loopback(host) is True


@pytest.mark.parametrize("host", ["example.com", "192.168.1.1", "localhost.evil.com", ""])
def test_is_not_loopback(host: str) -> None:
    assert is_loopback(host) is False


async def test_routing_bypasses_proxy_for_listed_hosts() -> None:
    """Запрос идёт через прокси, кроме хостов из списка обхода; решение — по хосту."""
    calls: list[str] = []
    bypass = partial(bypass_from_list, no_value="localhost;127.*;10.*;<local>")
    transport = routing_transport(calls, bypass=bypass)
    async with httpx.AsyncClient(transport=transport) as client:
        await client.get("https://example.com/a")
        await client.get("http://10.1.2.3/v2/")
        await client.get("http://172.16.0.1/v2/")
        await client.get("http://nexus/v2/")
        await client.get("https://example.org/b")
    assert calls == [
        "proxy example.com",
        "direct 10.1.2.3",
        "proxy 172.16.0.1",
        "direct nexus",
        "proxy example.org",
    ]


async def test_routing_without_bypass_list_always_uses_proxy() -> None:
    calls: list[str] = []
    transport = routing_transport(calls)
    async with httpx.AsyncClient(transport=transport) as client:
        await client.get("http://example.com/a")
    assert calls == ["proxy example.com"]


@pytest.mark.parametrize(
    "url", ["http://localhost:1234/v1", "http://127.0.0.1/v2/", "https://[::1]/a"]
)
async def test_routing_loopback_is_always_direct(url: str) -> None:
    """Петлевые адреса не уходят в прокси, даже если правила обхода их не называют."""
    calls: list[str] = []
    transport = routing_transport(calls)
    async with httpx.AsyncClient(transport=transport) as client:
        await client.get(url)
    assert calls == [f"direct {httpx.URL(url).host}"]


async def test_routing_scheme_without_proxy_goes_direct() -> None:
    """Прокси задан только для http: запрос по https идёт напрямую."""
    calls: list[str] = []
    transport = routing_transport(calls, proxies={"http": PROXIES["http"]})
    async with httpx.AsyncClient(transport=transport) as client:
        await client.get("https://example.com/a")
        await client.get("http://example.com/a")
    assert calls == ["direct example.com", "proxy example.com"]


async def test_every_transport_gets_the_trust_context() -> None:
    """NFR-CMP-06: системное доверие получают и прямые, и проксируемые запросы.

    Иначе за корпоративным прокси с подменой TLS соединение падает на проверке
    сертификата именно тогда, когда прокси есть.
    """
    client = create_client(proxies=PROXIES)
    try:
        transport = client._transport
        assert isinstance(transport, ProxyRoutingTransport)
        pools = [
            cast(httpx.AsyncHTTPTransport, item)._pool
            for item in (transport._direct, *transport._proxied.values())
        ]
        contexts = [pool._ssl_context for pool in pools]
        assert all(isinstance(context, truststore.SSLContext) for context in contexts)
        assert len({id(context) for context in contexts}) == 1  # один и тот же контекст
    finally:
        await client.aclose()


@respx.mock
async def test_request_logs_hide_key_like_values_without_scrubber(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Без переданного фильтра работает встроенный: ключ в адресе не попадает в журнал."""
    respx.get(url__regex=r"https://example\.com/asset.*").respond(200, content=b"data")
    client = create_client(proxies={})
    try:
        with caplog.at_level(logging.DEBUG, logger="sbx_studio.http"):
            await client.get("https://example.com/asset?token=abcdefgh12345678")
    finally:
        await client.aclose()
    assert "abcdefgh12345678" not in caplog.text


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


async def test_trust_context_adds_store_ca_on_top_of_system_trust(tmp_path: Path) -> None:
    """FR-REG-10: CA хранилища добавляется к системному доверию, не заменяя его."""
    source = (
        Path(__file__).resolve().parents[4] / "fixtures" / "demo-library" / "certs" / "demo-ca.pem"
    )
    ca_file = tmp_path / "corp-ca.pem"
    ca_file.write_bytes(source.read_bytes())

    def loaded(context: ssl.SSLContext) -> int:
        inner = cast(Any, context)._ctx
        return len(inner.get_ca_certs(binary_form=True))

    plain = trust_context()
    custom = trust_context(ca_file)
    assert loaded(custom) == loaded(plain) + 1
    assert custom.check_hostname is True
    assert custom.verify_mode == ssl.CERT_REQUIRED

    client = create_client(proxies={}, ca_file=ca_file)
    try:
        transport = client._transport
        assert isinstance(transport, httpx.AsyncHTTPTransport)
        pool_context = cast(Any, transport._pool._ssl_context)._ctx
        assert len(pool_context.get_ca_certs(binary_form=True)) == loaded(plain) + 1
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
