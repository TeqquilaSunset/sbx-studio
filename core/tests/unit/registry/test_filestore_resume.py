"""Докачка Range 206/200/416, проверка sha256, отмена и прогресс файлового клиента."""

from __future__ import annotations

import asyncio
import hashlib
import json
from pathlib import Path

import httpx
import pytest

from sbx_studio.registry import files as files_module
from sbx_studio.registry.files import FileStoreClient
from sbx_studio.shared.models import DownloadProgress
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
CONTENT = b"0123456789" * 20_000  # 200 000 байт — несколько блоков по 64 КиБ
DIGEST = hashlib.sha256(CONTENT).hexdigest()
PREFIX = CONTENT[:10_000]


def _manifest_bytes(content: bytes = CONTENT) -> bytes:
    manifest = make_manifest(content)
    return json.dumps(manifest, ensure_ascii=False).encode("utf-8")


def _sha_bytes(content: bytes = CONTENT) -> bytes:
    return f"{hashlib.sha256(content).hexdigest()}  {TAR_NAME}\n".encode()


def _serving_handler(
    seen: list[SeenRequest],
    *,
    content: bytes = CONTENT,
    manifest_bytes: bytes | None = None,
    sha_bytes: bytes | None = None,
    range_mode: str = "honor",
) -> Handler:
    m_bytes = manifest_bytes if manifest_bytes is not None else _manifest_bytes(content)
    s_bytes = sha_bytes if sha_bytes is not None else _sha_bytes(content)

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        url = item.url
        if request.method == "HEAD" and url.endswith(f"{TAR_NAME}"):
            return httpx.Response(200, headers={"Content-Length": str(len(content))})
        if url.endswith("manifest.json"):
            return httpx.Response(200, content=m_bytes)
        if url.endswith(f"{TAR_NAME}.sha256"):
            return httpx.Response(200, content=s_bytes)
        if url.endswith(TAR_NAME):
            range_header = item.headers.get("range")
            if range_header:
                if range_mode == "ignore":
                    return httpx.Response(
                        200,
                        content=content,
                        headers={"Content-Length": str(len(content))},
                    )
                if range_mode == "416":
                    return httpx.Response(
                        416,
                        headers={"Content-Range": f"bytes */{len(content)}"},
                    )
                offset = int(range_header.removeprefix("bytes=").removesuffix("-"))
                rest = content[offset:]
                return httpx.Response(
                    206,
                    content=rest,
                    headers={
                        "Content-Range": f"bytes {offset}-{len(content) - 1}/{len(content)}",
                        "Content-Length": str(len(rest)),
                    },
                )
            return httpx.Response(
                200,
                content=content,
                headers={"Content-Length": str(len(content))},
            )
        return httpx.Response(404)

    return handler


async def test_fetch_resumes_part_with_range_206(tmp_path: Path) -> None:
    """Имеющийся `.part` продолжается запросом Range и 206; итог сверяется по sha256."""
    seen: list[SeenRequest] = []
    http = mock_http(_serving_handler(seen))
    store = make_store("nexus-raw")
    destination = tmp_path / "nested" / TAR_NAME
    part = destination.with_name(destination.name + ".part")
    destination.parent.mkdir(parents=True)
    part.write_bytes(PREFIX)
    events: list[DownloadProgress] = []
    client = FileStoreClient(store, password="secret", client=http)
    try:
        result = await client.fetch(IMAGE, VERSION, destination, progress=events.append)
    finally:
        await http.aclose()

    assert destination.read_bytes() == CONTENT
    assert not part.exists()
    assert result.size == len(CONTENT)
    assert result.sha256 == DIGEST
    tar_requests = [item for item in seen if item.url.endswith(TAR_NAME)]
    assert len(tar_requests) == 1
    assert tar_requests[0].headers.get("range") == f"bytes={len(PREFIX)}-"
    assert events and events[-1].done == len(CONTENT)
    assert events[-1].total == len(CONTENT)


async def test_fetch_restarts_when_server_ignores_range_with_200(tmp_path: Path) -> None:
    """Сервер ответил 200 на Range: частичный файл перезаписывается с нуля."""
    seen: list[SeenRequest] = []
    http = mock_http(_serving_handler(seen, range_mode="ignore"))
    destination = tmp_path / TAR_NAME
    part = destination.with_name(destination.name + ".part")
    part.write_bytes(b"stale-part")
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        result = await client.fetch(IMAGE, VERSION, destination)
    finally:
        await http.aclose()

    assert destination.read_bytes() == CONTENT
    assert not part.exists()
    assert result.size == len(CONTENT)
    tar_requests = [item for item in seen if item.url.endswith(TAR_NAME)]
    assert tar_requests and tar_requests[0].headers.get("range") == "bytes=10-"


async def test_fetch_restarts_after_416(tmp_path: Path) -> None:
    """416 на докачку: `.part` сбрасывается, запрос повторяется без Range."""
    seen: list[SeenRequest] = []
    http = mock_http(_serving_handler(seen, range_mode="416"))
    destination = tmp_path / TAR_NAME
    part = destination.with_name(destination.name + ".part")
    part.write_bytes(CONTENT + b"extra")
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        result = await client.fetch(IMAGE, VERSION, destination)
    finally:
        await http.aclose()

    assert destination.read_bytes() == CONTENT
    assert not part.exists()
    assert result.sha256 == DIGEST
    tar_requests = [item for item in seen if item.url.endswith(TAR_NAME)]
    assert len(tar_requests) == 2
    assert tar_requests[0].headers.get("range") == f"bytes={len(CONTENT) + 5}-"
    assert tar_requests[1].headers.get("range") is None


async def test_fetch_restarts_on_wrong_content_range(tmp_path: Path) -> None:
    """206 с чужим Content-Range не пришивается к части: загрузка идёт заново."""
    seen: list[SeenRequest] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        url = item.url
        if url.endswith("manifest.json"):
            return httpx.Response(200, content=_manifest_bytes())
        if url.endswith(f"{TAR_NAME}.sha256"):
            return httpx.Response(200, content=_sha_bytes())
        if url.endswith(TAR_NAME):
            if item.headers.get("range"):
                return httpx.Response(
                    206,
                    content=CONTENT[len(PREFIX) :],
                    headers={
                        "Content-Range": f"bytes 0-{len(CONTENT) - 1}/{len(CONTENT)}",
                        "Content-Length": str(len(CONTENT) - len(PREFIX)),
                    },
                )
            return httpx.Response(
                200, content=CONTENT, headers={"Content-Length": str(len(CONTENT))}
            )
        return httpx.Response(404)

    http = mock_http(handler)
    destination = tmp_path / TAR_NAME
    part = destination.with_name(destination.name + ".part")
    part.write_bytes(PREFIX)
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        result = await client.fetch(IMAGE, VERSION, destination)
    finally:
        await http.aclose()
    assert destination.read_bytes() == CONTENT
    assert result.sha256 == DIGEST
    assert not part.exists()


async def test_fetch_digest_mismatch_removes_part_and_dest_absent(tmp_path: Path) -> None:
    """Несовпадение sha256: ошибка `store.digest_mismatch`, временный файл удалён."""
    wrong_manifest = make_manifest(CONTENT)
    wrong_manifest["sha256"] = "0" * 64
    wrong_sha = f"{'0' * 64}  {TAR_NAME}\n".encode()
    seen: list[SeenRequest] = []
    http = mock_http(
        _serving_handler(
            seen,
            manifest_bytes=json.dumps(wrong_manifest).encode(),
            sha_bytes=wrong_sha,
        )
    )
    destination = tmp_path / TAR_NAME
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        with pytest.raises(CodeError) as error_info:
            await client.fetch(IMAGE, VERSION, destination)
    finally:
        await http.aclose()
    assert error_info.value.body.code == "store.digest_mismatch"
    assert not destination.exists()
    assert not destination.with_name(destination.name + ".part").exists()


async def test_fetch_manifest_and_sidecar_conflict_is_digest_mismatch(
    tmp_path: Path,
) -> None:
    """Сумма в manifest.json не совпадает с файлом .sha256 — до скачивания ошибка."""
    seen: list[SeenRequest] = []
    other_sha = f"{'1' * 64}  {TAR_NAME}\n".encode()
    http = mock_http(_serving_handler(seen, sha_bytes=other_sha))
    destination = tmp_path / TAR_NAME
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        with pytest.raises(CodeError) as error_info:
            await client.fetch(IMAGE, VERSION, destination)
    finally:
        await http.aclose()
    assert error_info.value.body.code == "store.digest_mismatch"
    assert not any(item.url.endswith(TAR_NAME) for item in seen)


async def test_fetch_checksum_missing_when_tar_exists(tmp_path: Path) -> None:
    """Нет ни manifest.json, ни .sha256 при существующем таре — `store.checksum_missing`."""
    seen: list[SeenRequest] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        seen.append(item)
        if request.method == "HEAD" and item.url.endswith(TAR_NAME):
            return httpx.Response(200, headers={"Content-Length": "1"})
        return httpx.Response(404)

    http = mock_http(handler)
    destination = tmp_path / TAR_NAME
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        with pytest.raises(CodeError) as error_info:
            await client.fetch(IMAGE, VERSION, destination)
    finally:
        await http.aclose()
    assert error_info.value.body.code == "store.checksum_missing"
    assert not destination.exists()


async def test_fetch_missing_release_is_not_found(tmp_path: Path) -> None:
    """Отсутствующий выпуск: manifest, .sha256 и тар отвечают 404 — `store.not_found`."""

    async def handler(request: httpx.Request) -> httpx.Response:
        await request.aread()
        return httpx.Response(404)

    http = mock_http(handler)
    destination = tmp_path / TAR_NAME
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        with pytest.raises(CodeError) as error_info:
            await client.fetch(IMAGE, VERSION, destination)
    finally:
        await http.aclose()
    assert error_info.value.body.code == "store.release_not_found"
    assert not destination.exists()


async def test_fetch_cancellation_removes_part(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Отмена во время скачивания поднимает CancelledError и убирает `.part`."""
    monkeypatch.setattr(files_module, "PROGRESS_INTERVAL", 0.0)
    seen: list[SeenRequest] = []
    http = mock_http(_serving_handler(seen))
    destination = tmp_path / TAR_NAME
    cancelled = False
    events: list[DownloadProgress] = []

    def on_progress(progress: DownloadProgress) -> None:
        nonlocal cancelled
        events.append(progress)
        if progress.done > 0:
            cancelled = True

    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        with pytest.raises(asyncio.CancelledError):
            await client.fetch(
                IMAGE,
                VERSION,
                destination,
                progress=on_progress,
                is_cancelled=lambda: cancelled,
            )
    finally:
        await http.aclose()
    assert not destination.exists()
    assert not destination.with_name(destination.name + ".part").exists()
    assert any(0 < event.done < len(CONTENT) for event in events)


async def test_publish_progress_events_and_cancel(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Публикация даёт прогресс по блокам; отмена прекращает загрузку до manifest."""
    monkeypatch.setattr(files_module, "PROGRESS_INTERVAL", 0.0)
    tar = tmp_path / TAR_NAME
    tar.write_bytes(CONTENT)
    manifest = make_manifest(CONTENT)

    def make_handler(seen: list[tuple[str, str]]) -> Handler:
        async def handler(request: httpx.Request) -> httpx.Response:
            seen.append((request.method, str(request.url)))
            await request.aread()
            if request.method == "GET":
                return httpx.Response(404)
            return httpx.Response(201)

        return handler

    # Успешная публикация: события прогресса включают промежуточные.
    seen_ok: list[tuple[str, str]] = []
    http = mock_http(make_handler(seen_ok))
    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    events: list[DownloadProgress] = []
    try:
        await client.publish(IMAGE, VERSION, tar, manifest, progress=events.append)
    finally:
        await http.aclose()
    assert events and events[-1].done == len(CONTENT)
    assert events[-1].total == len(CONTENT)
    assert any(0 < event.done < len(CONTENT) for event in events)
    assert [item[0] for item in seen_ok].count("PUT") == 4

    # Отмена на первом блоке: дальше тара запрос не доходит.
    seen_cancel: list[tuple[str, str]] = []
    http = mock_http(make_handler(seen_cancel))
    cancelled = False

    def on_progress(progress: DownloadProgress) -> None:
        nonlocal cancelled
        if progress.done > 0:
            cancelled = True

    client = FileStoreClient(make_store("nexus-raw"), password="secret", client=http)
    try:
        with pytest.raises(asyncio.CancelledError):
            await client.publish(
                IMAGE,
                VERSION,
                tar,
                manifest,
                progress=on_progress,
                is_cancelled=lambda: cancelled,
            )
    finally:
        await http.aclose()
    assert all(url.endswith(TAR_NAME) for _method, url in seen_cancel)
