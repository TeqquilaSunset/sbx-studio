"""S3: подпись AWS SigV4 на фиксированном векторе и запросы path-style."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path

import httpx

from sbx_studio.registry.files import FileStoreClient
from sbx_studio.registry.files_s3 import (
    EMPTY_SHA256,
    S3_REGION,
    sigv4_headers,
)

from .support import (
    SeenRequest,
    capture,
    make_manifest,
    make_store,
    mock_http,
)

IMAGE = "dotnet10"
VERSION = "1.0.0"
TAR_NAME = "dotnet10-1.0.0.tar"
CONTENT = b"s3-tar-bytes-" * 200
DIGEST = hashlib.sha256(CONTENT).hexdigest()
ACCESS_KEY = "AKIA_TEST_KEY"
SECRET_KEY = "test/secret/key+"


def test_sigv4_fixed_vector_from_aws_docs() -> None:
    """Подпись совпадает с примером AWS SigV4 (GET с Range, пустое тело)."""
    headers = sigv4_headers(
        "GET",
        "https://examplebucket.s3.amazonaws.com/test.txt",
        {"Range": "bytes=0-9"},
        payload_sha256=EMPTY_SHA256,
        access_key="AKIAIOSFODNN7EXAMPLE",
        secret_key="wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
        region=S3_REGION,
        moment=datetime(2013, 5, 24, tzinfo=UTC),
    )
    assert S3_REGION == "us-east-1"
    assert headers == {
        "x-amz-date": "20130524T000000Z",
        "x-amz-content-sha256": EMPTY_SHA256,
        "Authorization": (
            "AWS4-HMAC-SHA256 "
            "Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, "
            "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, "
            "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
        ),
    }


async def test_s3_publish_fetch_path_style_and_signed_headers(tmp_path: Path) -> None:
    """S3: path-style `<endpoint>/<bucket>/<key>`, подпись PUT/GET/HEAD/Range."""
    objects: dict[str, bytes] = {}
    seen: list[SeenRequest] = []
    manifest = make_manifest(CONTENT)

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        url = item.url
        if request.method == "PUT":
            objects[url] = item.body
            return httpx.Response(201)
        if request.method == "GET":
            if url not in objects:
                return httpx.Response(404)
            data = objects[url]
            range_header = item.headers.get("range")
            if range_header and url.endswith(TAR_NAME):
                offset = int(range_header.removeprefix("bytes=").removesuffix("-"))
                rest = data[offset:]
                return httpx.Response(
                    206,
                    content=rest,
                    headers={
                        "Content-Range": f"bytes {offset}-{len(data) - 1}/{len(data)}",
                        "Content-Length": str(len(rest)),
                    },
                )
            return httpx.Response(200, content=data, headers={"Content-Length": str(len(data))})
        return httpx.Response(404)

    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    http = mock_http(handler)
    store = make_store(
        "s3",
        endpoint="https://s3.example.test",
        repository="sbx-bucket",
        namespace="team",
        username=ACCESS_KEY,
    )
    client = FileStoreClient(store, password=SECRET_KEY, client=http)
    try:
        result = await client.publish(IMAGE, VERSION, tar, manifest)
        destination = tmp_path / "resumed" / TAR_NAME
        destination.parent.mkdir()
        part = destination.with_name(destination.name + ".part")
        part.write_bytes(CONTENT[:1000])
        fetched = await client.fetch(IMAGE, VERSION, destination)
    finally:
        await http.aclose()

    base = "https://s3.example.test/sbx-bucket/team"
    assert result.url == f"{base}/{IMAGE}/{VERSION}/{TAR_NAME}"
    assert destination.read_bytes() == CONTENT
    assert fetched.sha256 == DIGEST
    assert fetched.manifest == manifest

    tar_put = next(item for item in seen if item.method == "PUT" and item.url.endswith(TAR_NAME))
    assert tar_put.body == CONTENT
    assert tar_put.headers["x-amz-content-sha256"] == DIGEST
    assert "SignedHeaders=content-length;content-type;host;" in tar_put.headers["authorization"]
    manifest_put = next(
        item for item in seen if item.method == "PUT" and item.url.endswith("manifest.json")
    )
    assert json.loads(manifest_put.body.decode("utf-8")) == manifest
    assert (
        manifest_put.headers["x-amz-content-sha256"]
        == hashlib.sha256(manifest_put.body).hexdigest()
    )

    range_get = next(
        item
        for item in seen
        if item.method == "GET" and item.url.endswith(TAR_NAME) and item.headers.get("range")
    )
    assert range_get.headers["range"] == "bytes=1000-"
    assert range_get.headers["x-amz-content-sha256"] == EMPTY_SHA256
    assert (
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date"
        in range_get.headers["authorization"]
    )

    index_get = next(
        item for item in seen if item.method == "GET" and item.url.endswith("index.json")
    )
    assert index_get.headers["x-amz-content-sha256"] == EMPTY_SHA256
    assert (
        "SignedHeaders=host;x-amz-content-sha256;x-amz-date" in index_get.headers["authorization"]
    )

    for item in seen:
        assert item.headers["authorization"].startswith(
            f"AWS4-HMAC-SHA256 Credential={ACCESS_KEY}/"
        )
        assert "/us-east-1/s3/aws4_request" in item.headers["authorization"]
        assert "x-amz-date" in item.headers
        assert item.url.startswith("https://s3.example.test/sbx-bucket/team/")


async def test_s3_anonymous_does_not_sign(tmp_path: Path) -> None:
    """Анонимный S3: без подписи и без заголовков x-amz-*; путь все тот же path-style."""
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
        "s3",
        endpoint="https://s3.example.test",
        repository="sbx-bucket",
        anonymous=True,
    )
    client = FileStoreClient(store, password="ignored-secret", client=http)
    try:
        await client.publish(IMAGE, VERSION, tar, make_manifest(CONTENT))
    finally:
        await http.aclose()

    assert seen
    assert seen[0].url == (f"https://s3.example.test/sbx-bucket/team/{IMAGE}/{VERSION}/{TAR_NAME}")
    for item in seen:
        assert "authorization" not in item.headers
        assert "x-amz-date" not in item.headers
        assert "x-amz-content-sha256" not in item.headers
