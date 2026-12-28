"""Прямые файловые хранилища: раскладка путей, публикация, каталог, HEAD, скачивание."""

from __future__ import annotations

import base64
import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest

from sbx_studio.registry.files import FileStoreClient, FileStoreType
from sbx_studio.shared.models import DownloadProgress

from .support import (
    SeenRequest,
    capture,
    make_manifest,
    make_store,
    mock_http,
)

CONTENT = b"tar-payload-" * 500
IMAGE = "dotnet10"
VERSION = "1.0.0"
TAR_NAME = "dotnet10-1.0.0.tar"
DIGEST = hashlib.sha256(CONTENT).hexdigest()


async def test_nexus_raw_publish_list_head_fetch(tmp_path: Path) -> None:
    """Полный цикл Nexus raw: пути, паспорт, сумма, индекс, HEAD, скачивание."""
    objects: dict[str, bytes] = {}
    seen: list[SeenRequest] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        url = item.url
        if request.method == "PUT":
            objects[url] = item.body
            return httpx.Response(201)
        if request.method == "GET":
            if url in objects:
                data = objects[url]
                return httpx.Response(200, content=data, headers={"Content-Length": str(len(data))})
            return httpx.Response(404)
        if request.method == "HEAD":
            if url in objects:
                data = objects[url]
                return httpx.Response(
                    200,
                    headers={
                        "Content-Length": str(len(data)),
                        "ETag": '"etag-1"',
                    },
                )
            return httpx.Response(404)
        return httpx.Response(405)

    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    manifest = make_manifest(CONTENT, title="Dotnet 10")
    base = "https://nexus.example.test/repository/sbx-raw/team"
    tar_url = f"{base}/{IMAGE}/{VERSION}/{TAR_NAME}"
    manifest_url = f"{base}/{IMAGE}/{VERSION}/manifest.json"
    checksum_url = f"{base}/{IMAGE}/{VERSION}/{TAR_NAME}.sha256"
    index_url = f"{base}/index.json"

    http = mock_http(handler)
    store = make_store("nexus-raw", repository="sbx-raw", namespace="team")
    client = FileStoreClient(store, password="store-secret-12345", client=http)
    try:
        events: list[DownloadProgress] = []
        result = await client.publish(
            IMAGE,
            VERSION,
            tar,
            manifest,
            progress=events.append,
        )

        assert result.url == tar_url
        assert result.size == len(CONTENT)
        assert result.sha256 == DIGEST
        assert result.created_at == datetime(2026, 12, 18, 10, 0, tzinfo=UTC)

        # Пишущий порядок: тар → manifest → .sha256 → чтение индекса → запись индекса.
        assert [(item.method, item.url) for item in seen] == [
            ("PUT", tar_url),
            ("PUT", manifest_url),
            ("PUT", checksum_url),
            ("GET", index_url),
            ("PUT", index_url),
        ]
        assert objects[tar_url] == CONTENT
        assert json.loads(objects[manifest_url].decode("utf-8")) == manifest
        assert objects[checksum_url] == f"{DIGEST}  {TAR_NAME}\n".encode()
        index_doc = json.loads(objects[index_url].decode("utf-8"))
        assert index_doc == {
            "schema": 1,
            "releases": [
                {
                    "image": IMAGE,
                    "version": VERSION,
                    "size": len(CONTENT),
                    "sha256": DIGEST,
                    "createdAt": "2026-12-18T10:00:00.000Z",
                    "title": "Dotnet 10",
                }
            ],
        }
        expected_basic = base64.b64encode(b"sbx-user:store-secret-12345").decode()
        assert all(item.headers.get("authorization") == f"Basic {expected_basic}" for item in seen)
        assert all(item.raw_path for item in seen)
        assert events and events[-1].done == len(CONTENT)
        assert events[-1].total == len(CONTENT)

        listed = await client.list_releases()
        assert len(listed) == 1
        entry = listed[0]
        assert (entry.image, entry.version, entry.size, entry.sha256) == (
            IMAGE,
            VERSION,
            len(CONTENT),
            DIGEST,
        )
        assert entry.title == "Dotnet 10"
        assert entry.created_at == datetime(2026, 12, 18, 10, 0, tzinfo=UTC)

        head = await client.head(IMAGE, VERSION)
        assert head.exists is True
        assert head.size == len(CONTENT)
        assert head.etag == '"etag-1"'
        assert head.sha256 == DIGEST

        release = await client.get_release(IMAGE, VERSION)
        assert release is not None
        assert release.size == len(CONTENT)
        assert release.sha256 == DIGEST

        missing = await client.head("other", VERSION)
        assert missing.exists is False
        assert await client.get_release("other", VERSION) is None

        destination = tmp_path / "downloaded" / TAR_NAME
        fetch_events: list[DownloadProgress] = []
        fetched = await client.fetch(
            IMAGE,
            VERSION,
            destination,
            progress=fetch_events.append,
        )
        assert destination.read_bytes() == CONTENT
        assert not destination.with_name(destination.name + ".part").exists()
        assert fetched.size == len(CONTENT)
        assert fetched.sha256 == DIGEST
        assert fetched.manifest == manifest
        assert fetch_events[-1].done == len(CONTENT)
        assert fetch_events[-1].total == len(CONTENT)
    finally:
        await http.aclose()


@pytest.mark.parametrize(
    ("file_type", "endpoint", "repository", "expected_base"),
    [
        (
            "nexus-raw",
            "https://nexus.example.test",
            "sbx-raw",
            "https://nexus.example.test/repository/sbx-raw/team/app",
        ),
        (
            "s3",
            "https://s3.example.test",
            "sbx-bucket",
            "https://s3.example.test/sbx-bucket/team/app",
        ),
        (
            "webdav",
            "https://dav.example.test",
            "prefix/sub",
            "https://dav.example.test/prefix/sub/team/app",
        ),
        (
            "http",
            "https://files.example.test/base/",
            "pub",
            "https://files.example.test/base/pub/team/app",
        ),
        (
            "http",
            "https://files.example.test",
            "",
            "https://files.example.test/team/app",
        ),
    ],
)
async def test_layout_for_each_file_type(
    file_type: FileStoreType,
    endpoint: str,
    repository: str,
    expected_base: str,
    tmp_path: Path,
) -> None:
    """Раскладка базы по типам хранилищ: repository в пути по правилам типа."""
    seen: list[SeenRequest] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        if request.method == "GET" and item.url.endswith("/index.json"):
            return httpx.Response(404)
        return httpx.Response(201)

    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    manifest = make_manifest(CONTENT)
    http = mock_http(handler)
    store = make_store(
        file_type,
        endpoint=endpoint,
        repository=repository,
        namespace="team/app",
        anonymous=True,
    )
    client = FileStoreClient(store, client=http)
    try:
        await client.publish(IMAGE, VERSION, tar, manifest)
    finally:
        await http.aclose()

    assert [(item.method, item.url) for item in seen] == [
        ("PUT", f"{expected_base}/{IMAGE}/{VERSION}/{TAR_NAME}"),
        ("PUT", f"{expected_base}/{IMAGE}/{VERSION}/manifest.json"),
        ("PUT", f"{expected_base}/{IMAGE}/{VERSION}/{TAR_NAME}.sha256"),
        ("GET", f"{expected_base}/index.json"),
        ("PUT", f"{expected_base}/index.json"),
    ]


async def test_publish_overwrites_index_entry(tmp_path: Path) -> None:
    """Повторная публикация той же версии заменяет запись каталога, а не дублирует."""
    objects: dict[str, bytes] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        if request.method == "PUT":
            objects[item.url] = item.body
            return httpx.Response(201)
        if request.method == "GET":
            if item.url in objects:
                return httpx.Response(200, content=objects[item.url])
            return httpx.Response(404)
        return httpx.Response(404)

    first = b"first-version"
    second = b"second-version-longer"
    tar = tmp_path / TAR_NAME
    http = mock_http(handler)
    store = make_store("nexus-raw")
    client = FileStoreClient(store, password="secret", client=http)
    try:
        tar.write_bytes(first)
        await client.publish(
            IMAGE,
            VERSION,
            tar,
            make_manifest(first, title="First", created_at="2026-12-17T09:00:00.000Z"),
        )
        tar.write_bytes(second)
        await client.publish(
            IMAGE,
            VERSION,
            tar,
            make_manifest(second, title="Second", created_at="2026-12-18T09:00:00.000Z"),
        )
        listed = await client.list_releases()
    finally:
        await http.aclose()
    assert len(listed) == 1
    assert listed[0].size == len(second)
    assert listed[0].sha256 == hashlib.sha256(second).hexdigest()
    assert listed[0].title == "Second"


async def test_release_complete_requires_index_entry_and_files(tmp_path: Path) -> None:
    """Полнота выпуска: запись индекса и тар, паспорт, сумма должны быть на месте."""
    objects: dict[str, bytes] = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        if request.method == "PUT":
            objects[item.url] = item.body
            return httpx.Response(201)
        data = objects.get(item.url)
        if data is None:
            return httpx.Response(404)
        if request.method == "HEAD":
            return httpx.Response(200, headers={"Content-Length": str(len(data))})
        if request.method == "GET":
            return httpx.Response(200, content=data, headers={"Content-Length": str(len(data))})
        return httpx.Response(405)

    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    http = mock_http(handler)
    store = make_store("nexus-raw")
    client = FileStoreClient(store, password="secret", client=http)
    try:
        assert await client.release_complete(IMAGE, VERSION) is False
        await client.publish(IMAGE, VERSION, tar, make_manifest(CONTENT))
        assert await client.release_complete(IMAGE, VERSION) is True
        base = "https://nexus.example.test/repository/sbx-raw/team"
        del objects[f"{base}/{IMAGE}/{VERSION}/manifest.json"]
        assert await client.release_complete(IMAGE, VERSION) is False
        objects[f"{base}/{IMAGE}/{VERSION}/manifest.json"] = b"{}"
        objects[f"{base}/{IMAGE}/{VERSION}/{TAR_NAME}.sha256"] = b"missing"
        assert await client.release_complete(IMAGE, VERSION) is False
    finally:
        await http.aclose()


@pytest.mark.parametrize("file_type", ["nexus-raw", "s3", "webdav", "http"])
async def test_anonymous_store_sends_no_auth_header(
    file_type: FileStoreType, tmp_path: Path
) -> None:
    """Анонимный режим: клиент не шлёт Authorization, даже если пароль передан."""
    seen: list[SeenRequest] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        if request.method == "GET":
            return httpx.Response(404)
        return httpx.Response(201)

    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    http = mock_http(handler)
    store = make_store(file_type, anonymous=True)
    client = FileStoreClient(store, password="ignored-password-123", client=http)
    try:
        assert client.anonymous is True
        await client.publish(IMAGE, VERSION, tar, make_manifest(CONTENT))
    finally:
        await http.aclose()
    assert seen
    assert all("authorization" not in item.headers for item in seen)
    assert all("x-amz-date" not in item.headers for item in seen)


async def test_webdav_uses_basic_and_layout(tmp_path: Path) -> None:
    """WebDAV: Basic-вход из username/password и префикс repository в пути."""
    seen: list[SeenRequest] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        if request.method == "GET":
            return httpx.Response(404)
        return httpx.Response(201)

    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    http = mock_http(handler)
    store = make_store(
        "webdav",
        endpoint="https://dav.example.test",
        repository="sbx/files",
        username="dav-user",
    )
    client = FileStoreClient(store, password="dav-secret", client=http)
    try:
        await client.publish(IMAGE, VERSION, tar, make_manifest(CONTENT))
    finally:
        await http.aclose()
    expected = "Basic " + base64.b64encode(b"dav-user:dav-secret").decode()
    assert seen
    assert all(item.headers.get("authorization") == expected for item in seen)
    assert seen[0].url == (f"https://dav.example.test/sbx/files/team/{IMAGE}/{VERSION}/{TAR_NAME}")
