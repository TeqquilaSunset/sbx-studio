"""Тесты фабрики HTTP-клиента ядра: прокси, доверие, сокрытие, отсутствие запросов при импорте."""

from __future__ import annotations

import logging
import ssl

import httpx
import pytest
import respx
import truststore

from sbx_studio.platform import http as http_module
from sbx_studio.platform.http import DEFAULT_TIMEOUT, create_client, proxy_mounts
from sbx_studio.shared.scrubber import SecretScrubber

SECRET = "super-secret-token-123456"


def test_no_requests_or_clients_at_import() -> None:
    """NFR-SEC-11: при импорте модуля никаких клиентов и запросов не создаётся."""
    namespace = vars(http_module)
    instances = [
        value
        for value in namespace.values()
        if isinstance(value, (httpx.AsyncClient, httpx.Client))
    ]
    assert instances == []


def test_proxy_mounts_build_scheme_transports() -> None:
    """Прокси из системного словаря превращаются в монтирования по схемам."""
    mounts = proxy_mounts(
        {
            "http": "http://proxy.local:8080",
            "https": "http://proxy.local:8080",
            "no": "localhost, .local, 10.0.0.0/8",
        }
    )
    assert set(mounts) == {"http://", "https://", "all://localhost", "all://*.local"}


def test_proxy_mounts_empty_proxies() -> None:
    """Без прокси монтирований нет — трафик идёт напрямую."""
    assert proxy_mounts({}) == {}


async def test_create_client_uses_truststore_context(monkeypatch: pytest.MonkeyPatch) -> None:
    """NFR-CMP-06: доверие — системное хранилище (truststore), прокси подставлены."""
    calls: list[bool] = []

    def fake_context(*_args: object, **_kwargs: object) -> ssl.SSLContext:
        calls.append(True)
        return ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)

    monkeypatch.setattr(truststore, "SSLContext", fake_context)
    client = create_client(proxies={"https": "http://proxy.local:8080"})
    try:
        assert calls == [True]
        patterns = [getattr(pattern, "pattern", str(pattern)) for pattern in client._mounts]
        assert "https://" in patterns
        assert client.timeout.connect == DEFAULT_TIMEOUT.connect
    finally:
        await client.aclose()


async def test_create_client_without_proxies_has_no_mounts() -> None:
    client = create_client(proxies={})
    try:
        assert not client._mounts
    finally:
        await client.aclose()


@respx.mock
async def test_request_logs_are_scrubbed(caplog: pytest.LogCaptureFixture) -> None:
    """NFR-SEC-07: адрес и заголовки проходят через SecretScrubber до журнала."""
    scrubber = SecretScrubber()
    scrubber.register(SECRET)
    respx.get("https://example.com/asset.tgz").respond(200, content=b"data")
    client = create_client(proxies={}, scrubber=scrubber)
    try:
        with caplog.at_level(logging.DEBUG, logger="sbx_studio.http"):
            response = await client.get(
                "https://example.com/asset.tgz",
                headers={"Authorization": f"Bearer {SECRET}"},
            )
        assert response.status_code == 200
    finally:
        await client.aclose()
    assert SECRET not in caplog.text
    assert "Bearer ***" in caplog.text
