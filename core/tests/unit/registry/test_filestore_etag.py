"""Запись index.json файлового хранилища с ETag/If-Match (T-3.13.100)."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import httpx
import pytest

from sbx_studio.registry.files import FileStoreClient
from sbx_studio.shared.problems import CodeError

from .support import SeenRequest, capture, make_manifest, make_store, mock_http

CONTENT = b"tar-payload-" * 500
IMAGE = "dotnet10"
VERSION = "1.0.0"
TAR_NAME = "dotnet10-1.0.0.tar"
BASE = "https://nexus.example.test/repository/sbx-raw/team"
INDEX_URL = f"{BASE}/index.json"
DIGEST = hashlib.sha256(CONTENT).hexdigest()


def _index_release(image: str, version: str) -> dict[str, object]:
    return {
        "image": image,
        "version": version,
        "size": len(CONTENT),
        "sha256": DIGEST,
        "createdAt": "2026-12-18T10:00:00.000Z",
        "title": "Dotnet 10",
    }


async def test_index_etag_conflict_retries_and_merges(tmp_path: Path) -> None:
    objects: dict[str, bytes] = {
        INDEX_URL: json.dumps({"schema": 1, "releases": [_index_release("old", "1.0.0")]}).encode(
            "utf-8"
        )
    }
    etag = "e1"
    seen: list[SeenRequest] = []
    conflicted = False

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal etag, conflicted
        item = await capture(request)
        seen.append(item)
        if request.method == "GET" and item.url == INDEX_URL:
            return httpx.Response(
                200,
                content=objects[INDEX_URL],
                headers={"ETag": etag, "Content-Length": str(len(objects[INDEX_URL]))},
            )
        if request.method == "PUT" and item.url == INDEX_URL:
            if not conflicted and item.headers.get("if-match") == "e1":
                conflicted = True
                objects[INDEX_URL] = json.dumps(
                    {"schema": 1, "releases": [_index_release("other", "1.0.0")]}
                ).encode("utf-8")
                etag = "e2"
                return httpx.Response(412)
            if item.headers.get("if-match") != etag:
                return httpx.Response(412)
            objects[INDEX_URL] = item.body
            etag = "e3"
            return httpx.Response(201)
        if request.method == "PUT":
            objects[item.url] = item.body
            return httpx.Response(201)
        return httpx.Response(404)

    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    http = mock_http(handler)
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        await client.publish(IMAGE, VERSION, tar, make_manifest(CONTENT))
    finally:
        await http.aclose()

    requests = [(item.method, item.url, item.headers.get("if-match")) for item in seen]
    assert requests == [
        ("PUT", f"{BASE}/{IMAGE}/{VERSION}/{TAR_NAME}", None),
        ("PUT", f"{BASE}/{IMAGE}/{VERSION}/manifest.json", None),
        ("PUT", f"{BASE}/{IMAGE}/{VERSION}/{TAR_NAME}.sha256", None),
        ("GET", INDEX_URL, None),
        ("PUT", INDEX_URL, "e1"),
        ("GET", INDEX_URL, None),
        ("PUT", INDEX_URL, "e2"),
    ]
    stored = json.loads(objects[INDEX_URL].decode("utf-8"))
    assert [(item["image"], item["version"]) for item in stored["releases"]] == [
        ("dotnet10", "1.0.0"),
        ("other", "1.0.0"),
    ]


async def test_index_without_etag_is_written_without_if_match(tmp_path: Path) -> None:
    objects: dict[str, bytes] = {}
    seen: list[SeenRequest] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        if request.method == "PUT":
            objects[item.url] = item.body
            return httpx.Response(201)
        if request.method == "GET" and item.url == INDEX_URL:
            return httpx.Response(404)
        return httpx.Response(404)

    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    http = mock_http(handler)
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        await client.publish(IMAGE, VERSION, tar, make_manifest(CONTENT))
    finally:
        await http.aclose()

    request_list = [(item.method, item.url) for item in seen]
    assert request_list == [
        ("PUT", f"{BASE}/{IMAGE}/{VERSION}/{TAR_NAME}"),
        ("PUT", f"{BASE}/{IMAGE}/{VERSION}/manifest.json"),
        ("PUT", f"{BASE}/{IMAGE}/{VERSION}/{TAR_NAME}.sha256"),
        ("GET", INDEX_URL),
        ("PUT", INDEX_URL),
    ]
    assert "if-match" not in seen[-1].headers
    stored = json.loads(objects[INDEX_URL].decode("utf-8"))
    assert len(stored["releases"]) == 1


async def test_index_conflict_persistent_raises_coded_error(tmp_path: Path) -> None:
    seen: list[SeenRequest] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        if request.method == "GET" and item.url == INDEX_URL:
            return httpx.Response(
                200,
                content=json.dumps({"schema": 1, "releases": []}).encode("utf-8"),
                headers={"ETag": "e1"},
            )
        if request.method == "PUT" and item.url == INDEX_URL:
            return httpx.Response(412)
        if request.method == "PUT":
            return httpx.Response(201)
        return httpx.Response(404)

    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    http = mock_http(handler)
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        with pytest.raises(CodeError) as error:
            await client.publish(IMAGE, VERSION, tar, make_manifest(CONTENT))
    finally:
        await http.aclose()

    assert error.value.body.code == "store.index_conflict"
    assert error.value.body.params == {"attempts": 3}
    index_puts = [item for item in seen if item.method == "PUT" and item.url == INDEX_URL]
    assert len(index_puts) == 3
    assert all(item.headers.get("if-match") == "e1" for item in index_puts)
