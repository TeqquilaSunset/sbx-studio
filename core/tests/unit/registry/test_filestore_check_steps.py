"""Проверка соединения `check_steps`: DNS, TLS, вход, каталог, прокси и 401/403."""

from __future__ import annotations

import ssl

import httpx
import pytest

from sbx_studio.library.models import Store
from sbx_studio.registry.files import FileStoreClient, StoreCheckStep

from .support import Handler, SeenRequest, capture, make_store, mock_http

EXPECTED_ORDER = ["dns", "tls", "auth", "catalog"]


async def _steps(
    store: Store,
    handler: Handler,
    *,
    password: str | None = "secret",
) -> tuple[list[StoreCheckStep], list[SeenRequest]]:
    seen: list[SeenRequest] = []

    async def wrapped(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        return await handler(request)

    http = mock_http(wrapped)
    client = FileStoreClient(store, password=password, client=http)
    try:
        steps = await client.check_steps()
    finally:
        await http.aclose()
    assert [step.code for step in steps] == EXPECTED_ORDER
    return steps, seen


def _by_code(steps: list[StoreCheckStep]) -> dict[str, StoreCheckStep]:
    return {step.code: step for step in steps}


async def _ok_handler(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, content=b'{"schema": 1, "releases": []}')


async def test_check_steps_success_with_credentials() -> None:
    """Успешный вход: все четыре шага ok, учётные данные приняты."""
    store = make_store("nexus-raw")
    steps, seen = await _steps(store, _ok_handler)
    by = _by_code(steps)
    assert [step.status for step in steps] == ["ok", "ok", "ok", "ok"]
    assert by["dns"].explanation.code == "store.check.dns.ok"
    assert by["tls"].explanation.code == "store.check.tls.ok"
    assert by["auth"].explanation.code == "store.check.auth.ok"
    assert by["catalog"].explanation.code == "store.check.catalog.ok"
    assert all(step.hint is None for step in steps)
    assert seen[0].url == ("https://nexus.example.test/repository/sbx-raw/team/index.json")
    assert seen[0].headers.get("authorization", "").startswith("Basic ")


async def test_check_steps_success_anonymous_is_marked() -> None:
    """Анонимное хранилище: шаг авторизации ok с кодом `anonymous`, без заголовка."""
    store = make_store("nexus-raw", anonymous=True)
    steps, seen = await _steps(store, _ok_handler, password="ignored")
    by = _by_code(steps)
    assert by["auth"].status == "ok"
    assert by["auth"].explanation.code == "store.check.auth.anonymous"
    assert "authorization" not in seen[0].headers


async def test_check_steps_http_address_skips_tls() -> None:
    """HTTP-адрес: шаг TLS пропущен с объяснением, остальные шаги работают."""
    store = make_store("http", endpoint="http://files.example.test")
    steps, _seen = await _steps(store, _ok_handler)
    by = _by_code(steps)
    assert by["tls"].status == "skipped"
    assert by["tls"].explanation.code == "store.check.tls.not_required"
    assert by["auth"].status == "ok"
    assert by["catalog"].status == "ok"


@pytest.mark.parametrize(
    ("status", "anonymous", "auth_code", "hint", "auth_status"),
    [
        (401, True, "store.check.auth.required", "store.hint.check_credentials", "failed"),
        (401, False, "store.check.auth.rejected", "store.hint.check_credentials", "failed"),
        (
            403,
            True,
            "store.check.auth.anonymous_forbidden",
            "store.hint.check_credentials",
            "failed",
        ),
        (
            403,
            False,
            "store.check.auth.forbidden",
            "store.hint.check_permissions",
            "failed",
        ),
    ],
)
async def test_check_steps_auth_failures_are_distinguishable(
    status: int,
    anonymous: bool,
    auth_code: str,
    hint: str,
    auth_status: str,
) -> None:
    """401/403 без учётных данных и с ними дают разные объяснения и подсказки."""

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status)

    store = make_store("nexus-raw", anonymous=anonymous)
    steps, _seen = await _steps(store, handler)
    by = _by_code(steps)
    assert by["auth"].status == auth_status
    assert by["auth"].explanation.code == auth_code
    assert by["auth"].hint == hint
    assert by["catalog"].status == "skipped"
    assert by["catalog"].explanation.code == "store.check.catalog.skipped"
    assert by["dns"].status == "ok"
    assert by["tls"].status == "ok"


async def test_check_steps_404_index_is_empty_catalog() -> None:
    """Отсутствующий index.json на прямом хранилище — читаемый пустой каталог."""

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404)

    steps, _seen = await _steps(make_store("nexus-raw"), handler)
    by = _by_code(steps)
    assert by["auth"].status == "ok"
    assert by["catalog"].status == "ok"
    assert by["catalog"].explanation.code == "store.check.catalog.ok"


async def test_check_steps_502_explained_as_proxy_or_channel() -> None:
    """502/503/504/407: шаг каталога failed с кодом gateway и подсказкой про прокси."""

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(502)

    steps, _seen = await _steps(make_store("nexus-raw"), handler)
    by = _by_code(steps)
    assert by["dns"].status == "ok"
    assert by["tls"].status == "ok"
    assert by["auth"].status == "skipped"
    assert by["auth"].explanation.code == "store.check.auth.skipped"
    assert by["catalog"].status == "failed"
    assert by["catalog"].explanation.code == "store.check.catalog.gateway"
    assert by["catalog"].hint == "store.hint.check_proxy"
    assert by["catalog"].explanation.params.get("status") == 502


async def test_check_steps_timeout_explained_as_proxy_or_channel() -> None:
    """Таймаут на подключении: шаг dns failed с кодом timeout и подсказкой про прокси."""

    async def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    steps, _seen = await _steps(make_store("nexus-raw"), handler)
    by = _by_code(steps)
    assert by["dns"].status == "failed"
    assert by["dns"].explanation.code == "store.check.dns.timeout"
    assert by["dns"].hint == "store.hint.check_proxy"
    assert [step.status for step in steps[1:]] == ["skipped", "skipped", "skipped"]
    assert all(step.code != "dns" and step.status == "skipped" for step in steps[1:])


async def test_check_steps_tls_failure() -> None:
    """Ошибка сертификата: dns ok, tls failed с подсказкой про ЦС."""

    async def handler(request: httpx.Request) -> httpx.Response:
        error = httpx.ConnectError("TLS handshake failed")
        error.__cause__ = ssl.SSLCertVerificationError(1, "certificate verify failed")
        raise error

    steps, _seen = await _steps(make_store("nexus-raw"), handler)
    by = _by_code(steps)
    assert by["dns"].status == "ok"
    assert by["tls"].status == "failed"
    assert by["tls"].explanation.code == "store.check.tls.failed"
    assert by["tls"].hint == "store.hint.check_ca"
    assert by["auth"].status == "skipped"
    assert by["catalog"].status == "skipped"


async def test_check_steps_proxy_error_and_connect_error() -> None:
    """Ошибка прокси отличается от общего отказа соединения по объяснению."""

    async def proxy_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ProxyError("proxy refused")

    proxy_steps, _ = await _steps(make_store("nexus-raw"), proxy_handler)
    proxy_by = _by_code(proxy_steps)
    assert proxy_by["dns"].status == "failed"
    assert proxy_by["dns"].explanation.code == "store.check.dns.proxy"
    assert proxy_by["dns"].hint == "store.hint.check_proxy"

    async def connect_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    connect_steps, _ = await _steps(make_store("nexus-raw"), connect_handler)
    connect_by = _by_code(connect_steps)
    assert connect_by["dns"].status == "failed"
    assert connect_by["dns"].explanation.code == "store.check.dns.failed"
    assert connect_by["dns"].hint == "store.hint.check_network"


async def test_check_steps_other_status_sets_catalog_failed() -> None:
    """Прочие ответы (500) не бросают исключение, а отмечают шаг каталога failed."""

    async def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500)

    steps, _seen = await _steps(make_store("nexus-raw"), handler)
    by = _by_code(steps)
    assert by["auth"].status == "skipped"
    assert by["catalog"].status == "failed"
    assert by["catalog"].explanation.code == "store.check.catalog.failed"
    assert by["catalog"].explanation.params.get("status") == 500


async def test_check_steps_github_probe_and_404_repository() -> None:
    """GitHub: проверка идёт по списку релизов; 404 репозитория — каталог не найден."""
    seen: list[SeenRequest] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        return httpx.Response(404)

    store = make_store(
        "github-release",
        endpoint="https://api.github.example.test",
        repository="owner/repo",
        namespace="team",
        anonymous=True,
    )
    steps, _seen = await _steps(store, handler)
    by = _by_code(steps)
    assert seen[0].url == ("https://api.github.example.test/repos/owner/repo/releases?per_page=1")
    assert by["auth"].status == "ok"
    assert by["auth"].explanation.code == "store.check.auth.anonymous"
    assert by["catalog"].status == "failed"
    assert by["catalog"].explanation.code == "store.check.catalog.not_found"
