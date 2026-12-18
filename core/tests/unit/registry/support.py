"""Общие помощники тестов файловых хранилищ (MockTransport, описания хранилищ)."""

from __future__ import annotations

import hashlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, cast

import httpx

from sbx_studio.library.models import Store, StoreAuth, StoreFile
from sbx_studio.registry.files import FileStoreType

Handler = Callable[[httpx.Request], Awaitable[httpx.Response]]


@dataclass
class SeenRequest:
    method: str
    url: str
    raw_path: str
    headers: dict[str, str]
    body: bytes


def make_store(
    file_type: FileStoreType = "nexus-raw",
    *,
    endpoint: str = "https://nexus.example.test",
    repository: str = "sbx-raw",
    namespace: str = "team",
    username: str | None = "sbx-user",
    anonymous: bool = False,
) -> Store:
    return Store(
        schema_version=1,
        title="Test store",
        kind="file",
        endpoint=endpoint,
        namespace=namespace,
        auth=StoreAuth(
            method="anonymous" if anonymous else "credentials",
            username=None if anonymous else username,
        ),
        file=StoreFile(type=file_type, repository=repository),
    )


def mock_http(handler: Handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.MockTransport(cast(Any, handler)),
        follow_redirects=True,
    )


def make_manifest(
    content: bytes,
    *,
    image: str = "dotnet10",
    version: str = "1.0.0",
    title: str = "Dotnet 10",
    created_at: str = "2026-12-18T10:00:00.000Z",
    **extra: Any,
) -> dict[str, Any]:
    manifest: dict[str, Any] = {
        "schema": 1,
        "image": image,
        "version": version,
        "title": title,
        "createdAt": created_at,
        "size": len(content),
        "sha256": hashlib.sha256(content).hexdigest(),
    }
    manifest.update(extra)
    return manifest


async def capture(request: httpx.Request) -> SeenRequest:
    body = await request.aread()
    return SeenRequest(
        method=request.method,
        url=str(request.url),
        raw_path=request.url.raw_path.decode("ascii"),
        headers={key.lower(): value for key, value in request.headers.items()},
        body=body,
    )
