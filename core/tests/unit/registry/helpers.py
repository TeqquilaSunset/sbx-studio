"""Синтетические OCI-образы и поддельный реестр на httpx.MockTransport."""

from __future__ import annotations

import base64
import json
import tarfile
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx

from sbx_studio.registry.oci_layout import (
    OCI_CONFIG_MEDIA_TYPE,
    OCI_LAYER_MEDIA_TYPE,
    OCI_MANIFEST_MEDIA_TYPE,
    build_oci_layout_tar,
    digest_bytes,
)


@dataclass(slots=True)
class SyntheticImage:
    """Собранный синтетический образ: манифест, конфигурация, слои."""

    manifest_bytes: bytes
    manifest_digest: str
    config_bytes: bytes
    config_digest: str
    layers: list[bytes]
    layer_digests: list[str]
    manifest: dict[str, Any]
    config: dict[str, Any]


def make_image(
    *,
    labels: Mapping[str, str] | None = None,
    layers: Sequence[bytes] = (b"layer-one\n",),
    created: str = "2026-12-18T10:00:00Z",
    config_extra: Mapping[str, Any] | None = None,
) -> SyntheticImage:
    """Собирает маленький валидный образ с указанными метками."""
    layer_list = [bytes(item) for item in layers]
    layer_digests = [digest_bytes(item) for item in layer_list]
    config: dict[str, Any] = {
        "architecture": "amd64",
        "os": "linux",
        "created": created,
        "config": {"Labels": dict(labels or {})},
        "rootfs": {"type": "layers", "diff_ids": layer_digests},
    }
    if config_extra:
        config.update(config_extra)
    config_bytes = json.dumps(config, separators=(",", ":")).encode("utf-8")
    config_digest = digest_bytes(config_bytes)
    manifest: dict[str, Any] = {
        "schemaVersion": 2,
        "mediaType": OCI_MANIFEST_MEDIA_TYPE,
        "config": {
            "mediaType": OCI_CONFIG_MEDIA_TYPE,
            "digest": config_digest,
            "size": len(config_bytes),
        },
        "layers": [
            {
                "mediaType": OCI_LAYER_MEDIA_TYPE,
                "digest": layer_digest,
                "size": len(layer),
            }
            for layer, layer_digest in zip(layer_list, layer_digests, strict=True)
        ],
    }
    manifest_bytes = json.dumps(manifest, separators=(",", ":")).encode("utf-8")
    manifest_digest = digest_bytes(manifest_bytes)
    return SyntheticImage(
        manifest_bytes=manifest_bytes,
        manifest_digest=manifest_digest,
        config_bytes=config_bytes,
        config_digest=config_digest,
        layers=layer_list,
        layer_digests=layer_digests,
        manifest=manifest,
        config=config,
    )


def build_image_tar(
    path: Path, image: SyntheticImage, *, name: str = "demo", version: str = "1.0.0"
) -> Path:
    """Пишет OCI-layout тар синтетического образа через сборщик модуля."""
    blobs = {
        image.config_digest: image.config_bytes,
        **dict(zip(image.layer_digests, image.layers, strict=True)),
    }
    build_oci_layout_tar(
        path,
        manifest_bytes=image.manifest_bytes,
        image=name,
        version=version,
        blobs=blobs,
    )
    return path


def write_raw_layout_tar(
    path: Path,
    *,
    manifest_bytes: bytes,
    config_bytes: bytes,
    layers: Mapping[str, bytes],
    index_descriptor_digest: str | None = None,
    legacy: bool = True,
    image: str = "demo",
    version: str = "1.0.0",
    stored_layers: Mapping[str, bytes] | None = None,
) -> Path:
    """Пишет tar вручную (для проверки битых и legacy-раскладок)."""
    manifest_digest = digest_bytes(manifest_bytes)
    config_digest = digest_bytes(config_bytes)
    entries: dict[str, bytes] = {
        "oci-layout": b'{"imageLayoutVersion":"1.0.0"}',
        "blobs/" + manifest_digest.replace(":", "/"): manifest_bytes,
        "blobs/" + config_digest.replace(":", "/"): config_bytes,
    }
    for layer_bytes in layers.values():
        layer_digest = digest_bytes(layer_bytes)
        entries["blobs/" + layer_digest.replace(":", "/")] = layer_bytes
    for digest, data in (stored_layers or {}).items():
        entries["blobs/" + digest.replace(":", "/")] = data
    if index_descriptor_digest is not None:
        descriptor_digest = index_descriptor_digest
    else:
        descriptor_digest = manifest_digest
    index = {
        "schemaVersion": 2,
        "mediaType": "application/vnd.oci.image.index.v1+json",
        "manifests": [
            {
                "mediaType": OCI_MANIFEST_MEDIA_TYPE,
                "digest": descriptor_digest,
                "size": len(manifest_bytes),
            }
        ],
    }
    entries["index.json"] = json.dumps(index).encode("utf-8")
    if legacy:
        entries["manifest.json"] = json.dumps(
            [
                {
                    "Config": "blobs/" + config_digest.replace(":", "/"),
                    "RepoTags": [f"{image}:{version}"],
                    "Layers": [
                        "blobs/" + digest_bytes(item).replace(":", "/") for item in layers.values()
                    ],
                }
            ]
        ).encode("utf-8")
    with tarfile.open(path, "w") as archive:
        for name, data in entries.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mtime = 0
            archive.addfile(info, _BytesReader(data))
    return path


class _BytesReader:
    """Минимальный fileobj для `tarfile.addfile`."""

    def __init__(self, data: bytes) -> None:
        self._data = data
        self._offset = 0

    def read(self, size: int = -1) -> bytes:
        if size < 0:
            chunk = self._data[self._offset :]
            self._offset = len(self._data)
            return chunk
        chunk = self._data[self._offset : self._offset + size]
        self._offset += len(chunk)
        return chunk


class FakeRegistry:
    """Поддельный OCI-реестр на `httpx.MockTransport` (Basic/Bearer, пагинация, загрузки)."""

    def __init__(
        self,
        *,
        prefix: str = "",
        namespace: str = "sbx",
        username: str | None = None,
        password: str | None = None,
        bearer: bool = False,
        anonymous_catalog: bool = False,
        challenge_scope: bool = True,
    ) -> None:
        self.prefix = prefix.rstrip("/")
        self.namespace = namespace.strip("/")
        self.username = username
        self.password = password
        self.bearer = bearer
        self.challenge_scope = challenge_scope
        self.token = "bearer-token-secret-value"
        self.catalog: list[str] = []
        self.tags: dict[str, list[str]] = {}
        self.manifests: dict[tuple[str, str], tuple[bytes, str]] = {}
        self.blobs: dict[str, bytes] = {}
        self.uploads: dict[str, bytearray] = {}
        self.requests: list[httpx.Request] = []
        self.token_requests: list[httpx.Request] = []
        self.override: Callable[[httpx.Request], httpx.Response | None] | None = None
        self.manifest_digest_override: str | None = None
        self.allow_v2_without_auth = False
        self.last_token_query: dict[str, list[str]] | None = None
        self.anonymous_catalog = anonymous_catalog
        self.patch_rejection: int | None = None
        self.monolithic_rejection: int | None = None

    # --- наполнение ---------------------------------------------------------

    def repo(self, image: str, namespace: str | None = None) -> str:
        ns = self.namespace if namespace is None else namespace.strip("/")
        return f"{ns}/{image.strip('/')}" if ns else image.strip("/")

    def seed_image(
        self,
        image: str,
        version: str,
        data: SyntheticImage,
        *,
        namespace: str | None = None,
    ) -> str:
        repo = self.repo(image, namespace)
        if repo not in self.catalog:
            self.catalog.append(repo)
        self.tags.setdefault(repo, [])
        if version not in self.tags[repo]:
            self.tags[repo].append(version)
        self.blobs[data.config_digest] = data.config_bytes
        for digest, layer in zip(data.layer_digests, data.layers, strict=True):
            self.blobs[digest] = layer
        self.manifests[(repo, version)] = (data.manifest_bytes, OCI_MANIFEST_MEDIA_TYPE)
        return data.manifest_digest

    # --- обработчик MockTransport ------------------------------------------

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.override is not None:
            overridden = self.override(request)
            if overridden is not None:
                return overridden
        url = request.url
        path = url.path
        if path == "/token" or path == f"{self.prefix}/token":
            return self._handle_token(request)
        if self.prefix:
            if not path.startswith(self.prefix + "/"):
                return httpx.Response(404, json={"errors": [{"code": "NOT_FOUND"}]})
            path = path[len(self.prefix) :]
        if not path.startswith("/v2/"):
            return httpx.Response(404, json={"errors": [{"code": "NOT_FOUND"}]})
        rest = path[len("/v2/") :]
        if rest == "":
            auth = self._check_auth(request, "registry:catalog:*")
            if auth is not None and not self.allow_v2_without_auth:
                return auth
            return httpx.Response(200, json={})
        if rest == "_catalog":
            return self._authorized(request, "registry:catalog:*") or self._handle_catalog(request)
        parts = rest.split("/")
        if len(parts) >= 3 and parts[-2:] == ["tags", "list"]:
            repo = "/".join(parts[:-2])
            scope = f"repository:{repo}:pull"
            auth = self._authorized(request, scope, repo=repo)
            return auth if auth is not None else self._handle_tags(request, repo)
        if "/blobs/uploads/" in rest:
            repo, _, tail = rest.partition("/blobs/uploads/")
            scope = f"repository:{repo}:pull,push"
            auth = self._authorized(request, scope, repo=repo)
            if auth is not None:
                return auth
            return self._handle_upload(request, repo, tail)
        if "/blobs/" in rest:
            repo, _, digest = rest.partition("/blobs/")
            scope = f"repository:{repo}:pull,push"
            auth = self._authorized(request, scope, repo=repo)
            return auth if auth is not None else self._handle_blob(request, digest)
        if "/manifests/" in rest:
            repo, _, reference = rest.partition("/manifests/")
            scope = f"repository:{repo}:pull,push"
            auth = self._authorized(request, scope, repo=repo)
            return auth if auth is not None else self._handle_manifest(request, repo, reference)
        return httpx.Response(404, json={"errors": [{"code": "NOT_FOUND"}]})

    # --- аутентификация -----------------------------------------------------

    def _expected_basic(self) -> str | None:
        if self.username is None or self.password is None:
            return None
        raw = f"{self.username}:{self.password}".encode()
        return "Basic " + base64.b64encode(raw).decode("ascii")

    def _challenge(
        self, request: httpx.Request, scope: str, *, repo: str | None = None
    ) -> dict[str, str]:
        if self.bearer:
            realm = f"{request.url.scheme}://{request.url.netloc.decode('ascii')}/token"
            value = f'Bearer realm="{realm}",service="fake-registry"'
            if self.challenge_scope:
                value += f',scope="{scope}"'
            return {"WWW-Authenticate": value}
        return {"WWW-Authenticate": 'Basic realm="fake-registry"'}

    def _check_auth(self, request: httpx.Request, scope: str) -> httpx.Response | None:
        if self.bearer:
            if request.headers.get("Authorization") == f"Bearer {self.token}":
                return None
            return httpx.Response(401, headers=self._challenge(request, scope))
        expected = self._expected_basic()
        if expected is None:
            return None
        if request.headers.get("Authorization") == expected:
            return None
        return httpx.Response(401, headers=self._challenge(request, scope))

    def _authorized(
        self,
        request: httpx.Request,
        scope: str,
        *,
        repo: str | None = None,
    ) -> httpx.Response | None:
        response = self._check_auth(request, scope)
        if response is None:
            return None
        if (
            repo is not None
            and self.anonymous_catalog
            and request.headers.get("Authorization") is None
        ):
            return None
        return response

    def _handle_token(self, request: httpx.Request) -> httpx.Response:
        self.token_requests.append(request)
        expected = self._expected_basic()
        if expected is not None and request.headers.get("Authorization") != expected:
            return httpx.Response(401, json={"errors": [{"code": "UNAUTHORIZED"}]})
        query = parse_qs(urlsplit(str(request.url)).query)
        if "service" in query:
            self.last_token_query = query
        return httpx.Response(200, json={"token": self.token})

    # --- каталог и теги -----------------------------------------------------

    @staticmethod
    def _page(
        items: list[str],
        request: httpx.Request,
        base_path: str,
    ) -> tuple[list[str], dict[str, str]]:
        query = parse_qs(urlsplit(str(request.url)).query)
        n_raw = (query.get("n") or ["100"])[0]
        n = max(1, int(n_raw))
        last = (query.get("last") or [""])[0]
        start = items.index(last) + 1 if last and last in items else 0
        chunk = items[start : start + n]
        headers: dict[str, str] = {}
        if start + n < len(items):
            next_last = chunk[-1]
            headers["Link"] = f'<{base_path}?last={next_last}&n={n}>; rel="next"'
        return chunk, headers

    def _handle_catalog(self, request: httpx.Request) -> httpx.Response:
        base_path = f"{self.prefix}/v2/_catalog"
        chunk, headers = self._page(self.catalog, request, base_path)
        return httpx.Response(200, json={"repositories": chunk}, headers=headers)

    def _handle_tags(self, request: httpx.Request, repo: str) -> httpx.Response:
        repo_tags = list(self.tags.get(repo, []))
        base_path = f"{self.prefix}/v2/{repo}/tags/list"
        chunk, headers = self._page(repo_tags, request, base_path)
        return httpx.Response(200, json={"name": repo, "tags": chunk}, headers=headers)

    # --- манифесты и блобы --------------------------------------------------

    def _handle_manifest(
        self,
        request: httpx.Request,
        repo: str,
        reference: str,
    ) -> httpx.Response:
        if request.method == "PUT":
            body = request.content
            digest = digest_bytes(body)
            media_type = request.headers.get("Content-Type", OCI_MANIFEST_MEDIA_TYPE)
            self.manifests[(repo, reference)] = (body, media_type)
            header_digest = self.manifest_digest_override or digest
            return httpx.Response(
                201,
                headers={
                    "Docker-Content-Digest": header_digest,
                    "Location": f"/v2/{repo}/manifests/{reference}",
                },
            )
        stored = self.manifests.get((repo, reference))
        if stored is None:
            return httpx.Response(404, json={"errors": [{"code": "MANIFEST_UNKNOWN"}]})
        body, media_type = stored
        digest = digest_bytes(body)
        headers = {
            "Content-Type": media_type,
            "Docker-Content-Digest": digest,
            "Content-Length": str(len(body)),
        }
        if request.method == "HEAD":
            return httpx.Response(200, headers=headers)
        return httpx.Response(200, content=body, headers=headers)

    def _handle_blob(self, request: httpx.Request, digest: str) -> httpx.Response:
        stored = self.blobs.get(digest)
        if stored is None:
            return httpx.Response(404, json={"errors": [{"code": "BLOB_UNKNOWN"}]})
        headers = {
            "Content-Type": "application/octet-stream",
            "Content-Length": str(len(stored)),
            "Docker-Content-Digest": digest,
        }
        if request.method == "HEAD":
            return httpx.Response(200, headers=headers)
        return httpx.Response(200, content=stored, headers=headers)

    def _upload_location(self, request: httpx.Request, repo: str, upload_id: str) -> str:
        return (
            f"{request.url.scheme}://{request.url.netloc.decode('ascii')}{self.prefix}"
            f"/v2/{repo}/blobs/uploads/{upload_id}?_state=state-{upload_id}"
        )

    def _handle_upload(
        self,
        request: httpx.Request,
        repo: str,
        tail: str,
    ) -> httpx.Response:
        if request.method == "POST":
            query = parse_qs(urlsplit(str(request.url)).query)
            digest = (query.get("digest") or [""])[0]
            if digest:
                if self.monolithic_rejection is not None:
                    return httpx.Response(self.monolithic_rejection)
                body = request.content
                actual = digest_bytes(body)
                if digest != actual:
                    return httpx.Response(400, json={"errors": [{"code": "DIGEST_INVALID"}]})
                self.blobs[actual] = body
                return httpx.Response(
                    201,
                    headers={
                        "Location": f"/v2/{repo}/blobs/{actual}",
                        "Docker-Content-Digest": actual,
                    },
                )
            upload_id = uuid.uuid4().hex[:8]
            self.uploads[upload_id] = bytearray()
            return httpx.Response(
                202,
                headers={"Location": self._upload_location(request, repo, upload_id)},
            )
        upload_id = tail.split("/")[0]
        if upload_id not in self.uploads:
            return httpx.Response(404, json={"errors": [{"code": "BLOB_UPLOAD_UNKNOWN"}]})
        buffer = self.uploads[upload_id]
        if request.method == "PATCH":
            if self.patch_rejection is not None:
                return httpx.Response(
                    self.patch_rejection,
                    json={"errors": [{"code": "UNSUPPORTED"}]},
                )
            content_range = request.headers.get("Content-Range")
            if content_range is None:
                return httpx.Response(400, json={"errors": [{"code": "RANGE_INVALID"}]})
            start_raw, _, end_raw = content_range.partition("-")
            start = int(start_raw)
            end = int(end_raw)
            body = request.content
            if start != len(buffer) or end - start + 1 != len(body):
                return httpx.Response(416, json={"errors": [{"code": "BLOB_UPLOAD_INVALID"}]})
            buffer.extend(body)
            return httpx.Response(
                202,
                headers={"Location": self._upload_location(request, repo, upload_id)},
            )
        if request.method == "PUT":
            query = parse_qs(urlsplit(str(request.url)).query)
            digest = (query.get("digest") or [""])[0]
            body = request.content
            if body:
                buffer.extend(body)
            actual = digest_bytes(bytes(buffer))
            if digest != actual:
                return httpx.Response(400, json={"errors": [{"code": "DIGEST_INVALID"}]})
            self.blobs[actual] = bytes(buffer)
            return httpx.Response(
                201,
                headers={"Location": f"/v2/{repo}/blobs/{actual}"},
            )
        return httpx.Response(405)


def main_transport(registry: FakeRegistry) -> httpx.MockTransport:
    return httpx.MockTransport(registry.handler)


__all__ = [
    "FakeRegistry",
    "SyntheticImage",
    "build_image_tar",
    "main_transport",
    "make_image",
    "write_raw_layout_tar",
]
