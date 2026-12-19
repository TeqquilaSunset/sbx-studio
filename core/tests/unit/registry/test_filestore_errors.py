"""Ошибки `store.*`, проверки паспорта, сокрытие секретов и переводы кодов."""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
import ssl
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest

from sbx_studio.registry import files as files_module
from sbx_studio.registry import files_models as models_module
from sbx_studio.registry import files_s3 as s3_module
from sbx_studio.registry.files import FileStoreClient, FileStoreRelease
from sbx_studio.shared.problems import CodeError

from .support import (
    Handler,
    SeenRequest,
    capture,
    make_manifest,
    make_store,
    mock_http,
)

IMAGE = "dotnet10"
VERSION = "1.0.0"
TAR_NAME = "dotnet10-1.0.0.tar"
CONTENT = b"error-test-tar-" * 100
DIGEST = hashlib.sha256(CONTENT).hexdigest()


def _manifest_bytes(content: bytes = CONTENT) -> bytes:
    return json.dumps(make_manifest(content), ensure_ascii=False).encode("utf-8")


def _sha_bytes(content: bytes = CONTENT) -> bytes:
    return f"{hashlib.sha256(content).hexdigest()}  {TAR_NAME}\n".encode()


async def _publish_error(
    tmp_path: Path, manifest: dict[str, Any]
) -> tuple[CodeError, list[SeenRequest]]:
    seen: list[SeenRequest] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.append(await capture(request))
        return httpx.Response(201)

    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    http = mock_http(handler)
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        with pytest.raises(CodeError) as error_info:
            await client.publish(IMAGE, VERSION, tar, manifest)
    finally:
        await http.aclose()
    return error_info.value, seen


async def test_publish_manifest_sha_mismatch_makes_no_requests(tmp_path: Path) -> None:
    """Сумма тара не совпала с паспортом до отправки — `store.digest_mismatch`."""
    manifest = make_manifest(CONTENT)
    manifest["sha256"] = "0" * 64
    error, seen = await _publish_error(tmp_path, manifest)
    assert error.body.code == "store.digest_mismatch"
    assert error.body.params.get("expected") == "0" * 64
    assert error.body.params.get("actual") == DIGEST
    assert seen == []


@pytest.mark.parametrize(
    "mutation",
    [
        lambda m: m.update({"size": m["size"] + 1}),
        lambda m: m.update({"image": "other"}),
        lambda m: m.update({"version": "9.9.9"}),
        lambda m: m.update({"sha256": "not-a-digest"}),
        lambda m: m.update({"blob": object()}),
    ],
)
async def test_publish_manifest_validation_errors(
    tmp_path: Path, mutation: Callable[[dict[str, Any]], None]
) -> None:
    """Рассогласованный или несериализуемый паспорт — `store.manifest_invalid` до сети."""
    manifest: dict[str, Any] = make_manifest(CONTENT)
    mutation(manifest)
    error, seen = await _publish_error(tmp_path, manifest)
    assert error.body.code == "store.manifest_invalid"
    assert seen == []


async def test_publish_missing_tar_file_is_transfer_failed(tmp_path: Path) -> None:
    """Нет локального тара — `store.transfer_failed` без сетевых запросов."""

    async def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("no network expected")

    http = mock_http(handler)
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        with pytest.raises(CodeError) as error_info:
            await client.publish(
                IMAGE,
                VERSION,
                tmp_path / "missing.tar",
                make_manifest(CONTENT),
            )
    finally:
        await http.aclose()
    assert error_info.value.body.code == "store.transfer_failed"


async def test_catalog_errors_and_parsing(tmp_path: Path) -> None:
    """Каталог: 500 и битый JSON/схема — `store.catalog_failed`, 403 — `unauthorized`."""

    def make_client_for(response: httpx.Response) -> FileStoreClient:
        async def handler(request: httpx.Request) -> httpx.Response:
            await request.aread()
            return response

        return FileStoreClient(
            make_store("nexus-raw"), password="secret", client=mock_http(handler)
        )

    async def run(response: httpx.Response) -> CodeError | list[FileStoreRelease]:
        client = make_client_for(response)
        try:
            return await client.list_releases()
        except CodeError as error:
            return error

    error_500 = await run(httpx.Response(500))
    assert isinstance(error_500, CodeError)
    assert error_500.body.code == "store.catalog_failed"
    assert error_500.body.params.get("status") == 500

    error_json = await run(httpx.Response(200, content=b"{not-json"))
    assert isinstance(error_json, CodeError)
    assert error_json.body.code == "store.catalog_failed"

    error_schema = await run(
        httpx.Response(200, content=json.dumps({"schema": 2, "releases": []}).encode())
    )
    assert isinstance(error_schema, CodeError)
    assert error_schema.body.code == "store.catalog_failed"

    error_extra = await run(
        httpx.Response(
            200,
            content=json.dumps(
                {
                    "schema": 1,
                    "releases": [
                        {
                            "image": IMAGE,
                            "version": VERSION,
                            "size": 1,
                            "sha256": "a" * 64,
                            "extra": True,
                        }
                    ],
                }
            ).encode(),
        )
    )
    assert isinstance(error_extra, CodeError)
    assert error_extra.body.code == "store.catalog_failed"

    error_403 = await run(httpx.Response(403))
    assert isinstance(error_403, CodeError)
    assert error_403.body.code == "store.unauthorized"

    assert await run(httpx.Response(404)) == []


async def test_transfer_status_and_network_errors(tmp_path: Path) -> None:
    """Статусы и сбои сети: 502 → transfer_failed, 401/403 → unauthorized, 404 → not_found."""
    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)

    async def run_publish(handler: Handler) -> CodeError:
        http = mock_http(handler)
        client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
        try:
            with pytest.raises(CodeError) as error_info:
                await client.publish(IMAGE, VERSION, tar, make_manifest(CONTENT))
        finally:
            await http.aclose()
        return error_info.value

    async def put_502(request: httpx.Request) -> httpx.Response:
        await request.aread()
        return httpx.Response(502)

    error = await run_publish(put_502)
    assert error.body.code == "store.transfer_failed"
    assert error.body.params.get("status") == 502

    async def put_timeout(request: httpx.Request) -> httpx.Response:
        await request.aread()
        raise httpx.ReadTimeout("timed out")

    assert (await run_publish(put_timeout)).body.code == "store.unreachable"

    async def put_tls(request: httpx.Request) -> httpx.Response:
        await request.aread()
        failure = httpx.ConnectError("TLS failed")
        failure.__cause__ = ssl.SSLCertVerificationError(1, "certificate verify failed")
        raise failure

    assert (await run_publish(put_tls)).body.code == "store.tls_failed"

    async def fetch_manifest_401(request: httpx.Request) -> httpx.Response:
        await request.aread()
        if request.url.path.endswith("manifest.json"):
            return httpx.Response(401)
        return httpx.Response(404)

    async def fetch_tar_404(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        if item.url.endswith("manifest.json"):
            return httpx.Response(200, content=_manifest_bytes())
        if item.url.endswith(f"{TAR_NAME}.sha256"):
            return httpx.Response(200, content=_sha_bytes())
        return httpx.Response(404)

    async def fetch_timeout(request: httpx.Request) -> httpx.Response:
        await request.aread()
        raise httpx.ConnectTimeout("connect timeout")

    for handler, expected in [
        (fetch_manifest_401, "store.unauthorized"),
        (fetch_tar_404, "store.release_not_found"),
        (fetch_timeout, "store.unreachable"),
    ]:
        http = mock_http(handler)
        client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
        try:
            with pytest.raises(CodeError) as error_info:
                await client.fetch(IMAGE, VERSION, tmp_path / f"{expected}.tar")
        finally:
            await http.aclose()
        assert error_info.value.body.code == expected


async def test_fetch_invalid_manifest_json(tmp_path: Path) -> None:
    """Битый manifest.json при скачивании — `store.manifest_invalid` до тара."""
    seen: list[SeenRequest] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen.append(await capture(request))
        if request.url.path.endswith("manifest.json"):
            return httpx.Response(200, content=b"{broken")
        return httpx.Response(404)

    http = mock_http(handler)
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        with pytest.raises(CodeError) as error_info:
            await client.fetch(IMAGE, VERSION, tmp_path / TAR_NAME)
    finally:
        await http.aclose()
    assert error_info.value.body.code == "store.manifest_invalid"
    assert not any(item.url.endswith(TAR_NAME) for item in seen)


async def test_head_statuses_and_sidecar_absent(tmp_path: Path) -> None:
    """HEAD: 404 — exists=False; 403 — unauthorized; нет .sha256 — sha256=None."""
    seen: list[SeenRequest] = []

    async def handler_404(request: httpx.Request) -> httpx.Response:
        seen.append(await capture(request))
        return httpx.Response(404)

    http = mock_http(handler_404)
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        info = await client.head(IMAGE, VERSION)
    finally:
        await http.aclose()
    assert info.exists is False
    assert len(seen) == 1  # боковой файл при отсутствии тара не запрашивается

    async def handler_sidecar(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        if request.method == "HEAD":
            return httpx.Response(200, headers={"Content-Length": "123", "ETag": '"abc"'})
        return httpx.Response(404)

    seen.clear()
    http = mock_http(handler_sidecar)
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        info = await client.head(IMAGE, VERSION)
    finally:
        await http.aclose()
    assert info.exists is True
    assert info.size == 123
    assert info.etag == '"abc"'
    assert info.sha256 is None
    assert [item.method for item in seen] == ["HEAD", "GET"]

    async def handler_403(request: httpx.Request) -> httpx.Response:
        await request.aread()
        return httpx.Response(403)

    http = mock_http(handler_403)
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        with pytest.raises(CodeError) as error_info:
            await client.head(IMAGE, VERSION)
    finally:
        await http.aclose()
    assert error_info.value.body.code == "store.unauthorized"


async def test_secrets_not_in_error_technical_or_logs(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Пароль, Basic-заголовок и токен не попадают в technical, params и журналы."""
    marker = "super-secret-store-password-12345"
    basic_token = base64.b64encode(f"sbx-user:{marker}".encode()).decode()

    async def handler(request: httpx.Request) -> httpx.Response:
        await request.aread()
        raise httpx.ConnectError(
            f"boom password={marker} auth=Basic {basic_token} "
            f"header={request.headers.get('authorization')}"
        )

    caplog.set_level(logging.DEBUG)
    http = mock_http(handler)
    client = FileStoreClient(
        make_store("nexus-raw", username="sbx-user"), password=marker, client=http
    )
    try:
        with pytest.raises(CodeError) as error_info:
            await client.fetch(IMAGE, VERSION, Path("unused.tar"))
    finally:
        await http.aclose()

    error = error_info.value
    assert error.body.code == "store.unreachable"
    serialized = json.dumps(error.body.model_dump(mode="json"), ensure_ascii=False)
    assert marker not in serialized
    assert basic_token not in serialized
    assert "***" in error.body.technical
    assert marker not in caplog.text
    assert basic_token not in caplog.text


async def test_github_token_not_in_error_technical(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Токен GitHub (Bearer) не попадает в технический текст ошибки и журналы."""
    token = "ghp_error_token_1234567890"

    async def handler(request: httpx.Request) -> httpx.Response:
        await request.aread()
        raise httpx.ConnectError(f"failed with Bearer {token}")

    caplog.set_level(logging.DEBUG)
    http = mock_http(handler)
    store = make_store(
        "github-release",
        endpoint="https://api.github.example.test",
        repository="owner/repo",
        username=None,
    )
    client = FileStoreClient(store, password=token, client=http)
    try:
        with pytest.raises(CodeError) as error_info:
            await client.list_releases()
    finally:
        await http.aclose()
    assert error_info.value.body.code == "store.unreachable"
    assert token not in error_info.value.body.technical
    assert token not in json.dumps(
        error_info.value.body.model_dump(mode="json"), ensure_ascii=False
    )
    assert token not in caplog.text


def test_store_codes_and_hints_translated_in_common_locales() -> None:
    """Все коды `store.*` из модулей клиента переведены в ru/en common.json."""
    sources = [
        Path(files_module.__file__).read_text(encoding="utf-8"),
        Path(models_module.__file__).read_text(encoding="utf-8"),
        Path(s3_module.__file__).read_text(encoding="utf-8"),
    ]
    codes: set[str] = set()
    for source in sources:
        codes.update(re.findall(r"[\"'](store\.[a-z0-9_.]+)[\"']", source))
    assert "store.unreachable" in codes
    assert "store.check.catalog.gateway" in codes
    assert "store.hint.check_proxy" in codes

    locales = Path(__file__).resolve().parents[4] / "web" / "src" / "locales"
    for lang in ("ru", "en"):
        data = json.loads((locales / lang / "common.json").read_text(encoding="utf-8"))
        missing = sorted(code for code in codes if code not in data)
        assert missing == [], f"{lang}/common.json: missing {missing}"
