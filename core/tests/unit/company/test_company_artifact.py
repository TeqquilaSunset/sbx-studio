"""Чтение артефакта профиля компании из OCI-реестра (5.12, T-3.14.16).

Репозиторий `<namespace>/sbx-studio-company-profile`, тег `latest`: обычный
OCI-манифест образа, конфигурация с меткой роли `company-profile` и один слой
`application/vnd.sbx-studio.company-profile.v1+yaml`. Проверяются: найден,
404, не та метка роли, не тот слой, ошибка входа (401), чужая кодировка.
"""

from __future__ import annotations

import base64
import json
from typing import Any

import httpx
import pytest

from sbx_studio.registry.oci import (
    COMPANY_PROFILE_IMAGE,
    COMPANY_PROFILE_LAYER_MEDIA_TYPE,
    COMPANY_PROFILE_ROLE_LABEL,
    COMPANY_PROFILE_TAG,
    OciRegistryClient,
)
from sbx_studio.registry.oci_layout import (
    OCI_CONFIG_MEDIA_TYPE,
    OCI_LAYER_MEDIA_TYPE,
    OCI_MANIFEST_MEDIA_TYPE,
    digest_bytes,
)
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber

PROFILE_TEXT = (
    "schema: 1\n"
    "title: Профиль компании «Пример»\n"
    "version: '2027.01'\n"
    "sbx:\n"
    "  proxy: http://proxy.corp.example:8080\n"
)
ROLE_LABEL = COMPANY_PROFILE_ROLE_LABEL
ENDPOINT = "http://127.0.0.1:5000"
NAMESPACE = "sbx"
REPO = f"{NAMESPACE}/{COMPANY_PROFILE_IMAGE}"


class _ProfileRegistry:
    """Минимальный реестр на MockTransport: манифест, конфигурация и слой профиля."""

    def __init__(
        self,
        *,
        profile_text: str | None = PROFILE_TEXT,
        layer_bytes: bytes | None = None,
        role: str = "company-profile",
        layer_media_type: str = COMPANY_PROFILE_LAYER_MEDIA_TYPE,
        username: str | None = None,
        password: str | None = None,
        manifest_media_type: str = OCI_MANIFEST_MEDIA_TYPE,
        schema_version: int = 2,
        extra_layers: bool = False,
    ) -> None:
        self.repo = REPO
        self.username = username
        self.password = password
        self.manifest_bytes: bytes | None = None
        self.manifest_digest: str | None = None
        self.blobs: dict[str, bytes] = {}
        if profile_text is not None or layer_bytes is not None:
            self._seed(
                profile_text=profile_text,
                layer_bytes=layer_bytes,
                role=role,
                layer_media_type=layer_media_type,
                manifest_media_type=manifest_media_type,
                schema_version=schema_version,
                extra_layers=extra_layers,
            )

    def _seed(
        self,
        *,
        profile_text: str | None,
        layer_bytes: bytes | None,
        role: str,
        layer_media_type: str,
        manifest_media_type: str,
        schema_version: int,
        extra_layers: bool,
    ) -> None:
        layer = layer_bytes if layer_bytes is not None else (profile_text or "").encode("utf-8")
        layer_digest = digest_bytes(layer)
        config = {
            "architecture": "unknown",
            "os": "unknown",
            "config": {
                "Labels": {
                    ROLE_LABEL: role,
                    "io.sbx-studio.profile.version": "2027.01",
                    "io.sbx-studio.profile.title": "Профиль компании «Пример»",
                }
            },
            "rootfs": {"type": "layers", "diff_ids": []},
        }
        config_bytes = json.dumps(config, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        config_digest = digest_bytes(config_bytes)
        layers: list[dict[str, Any]] = [
            {"mediaType": layer_media_type, "digest": layer_digest, "size": len(layer)}
        ]
        blobs = {config_digest: config_bytes, layer_digest: layer}
        if extra_layers:
            second = b"second layer\n"
            second_digest = digest_bytes(second)
            blobs[second_digest] = second
            layers.append(
                {
                    "mediaType": OCI_LAYER_MEDIA_TYPE,
                    "digest": second_digest,
                    "size": len(second),
                }
            )
        manifest = {
            "schemaVersion": schema_version,
            "mediaType": manifest_media_type,
            "config": {
                "mediaType": OCI_CONFIG_MEDIA_TYPE,
                "digest": config_digest,
                "size": len(config_bytes),
            },
            "layers": layers,
        }
        manifest_bytes = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode(
            "utf-8"
        )
        self.blobs = blobs
        self.manifest_bytes = manifest_bytes
        self.manifest_digest = digest_bytes(manifest_bytes)

    def _authorized(self, request: httpx.Request) -> bool:
        if self.username is None or self.password is None:
            return True
        raw = f"{self.username}:{self.password}".encode()
        expected = "Basic " + base64.b64encode(raw).decode("ascii")
        return str(request.headers.get("Authorization") or "") == expected

    def handler(self, request: httpx.Request) -> httpx.Response:
        if not self._authorized(request):
            return httpx.Response(401, headers={"WWW-Authenticate": 'Basic realm="fake"'})
        path = request.url.path
        manifest_path = f"/v2/{self.repo}/manifests/{COMPANY_PROFILE_TAG}"
        if path == manifest_path:
            if self.manifest_bytes is None or self.manifest_digest is None:
                return httpx.Response(404, json={"errors": [{"code": "MANIFEST_UNKNOWN"}]})
            return httpx.Response(
                200,
                content=self.manifest_bytes,
                headers={
                    "Content-Type": OCI_MANIFEST_MEDIA_TYPE,
                    "Docker-Content-Digest": self.manifest_digest,
                },
            )
        prefix = f"/v2/{self.repo}/blobs/"
        if path.startswith(prefix):
            digest = path[len(prefix) :]
            data = self.blobs.get(digest)
            if data is None:
                return httpx.Response(404, json={"errors": [{"code": "BLOB_UNKNOWN"}]})
            return httpx.Response(200, content=data)
        return httpx.Response(404, json={"errors": [{"code": "NOT_FOUND"}]})


def _client(
    registry: _ProfileRegistry, *, username: str | None = None, password: str | None = None
) -> OciRegistryClient:
    http_client = httpx.AsyncClient(transport=httpx.MockTransport(registry.handler))
    return OciRegistryClient(
        endpoint=ENDPOINT,
        namespace=NAMESPACE,
        username=username,
        password=password,
        client=http_client,
        scrubber=SecretScrubber(),
    )


async def test_fetch_company_profile_returns_text_and_digest() -> None:
    registry = _ProfileRegistry()
    client = _client(registry)
    try:
        artifact = await client.fetch_company_profile()
    finally:
        await client.aclose()

    assert artifact is not None
    assert artifact.text == PROFILE_TEXT
    assert artifact.digest == registry.manifest_digest
    assert artifact.labels[ROLE_LABEL] == "company-profile"


async def test_fetch_company_profile_missing_repository_is_none() -> None:
    registry = _ProfileRegistry(profile_text=None)
    client = _client(registry)
    try:
        assert await client.fetch_company_profile() is None
    finally:
        await client.aclose()


async def test_fetch_company_profile_wrong_role_is_invalid() -> None:
    registry = _ProfileRegistry(role="something-else")
    client = _client(registry)
    try:
        with pytest.raises(CodeError) as caught:
            await client.fetch_company_profile()
    finally:
        await client.aclose()
    assert caught.value.body.code == "company.profile_invalid"
    assert "role" in caught.value.body.technical


async def test_fetch_company_profile_wrong_layer_media_type_is_invalid() -> None:
    registry = _ProfileRegistry(layer_media_type=OCI_LAYER_MEDIA_TYPE)
    client = _client(registry)
    try:
        with pytest.raises(CodeError) as caught:
            await client.fetch_company_profile()
    finally:
        await client.aclose()
    assert caught.value.body.code == "company.profile_invalid"


async def test_fetch_company_profile_extra_layer_is_invalid() -> None:
    registry = _ProfileRegistry(extra_layers=True)
    client = _client(registry)
    try:
        with pytest.raises(CodeError) as caught:
            await client.fetch_company_profile()
    finally:
        await client.aclose()
    assert caught.value.body.code == "company.profile_invalid"


async def test_fetch_company_profile_not_utf8_is_invalid() -> None:
    registry = _ProfileRegistry(layer_bytes=b"\xff\xfe\x00")
    client = _client(registry)
    try:
        with pytest.raises(CodeError) as caught:
            await client.fetch_company_profile()
    finally:
        await client.aclose()
    assert caught.value.body.code == "company.profile_invalid"


async def test_fetch_company_profile_unauthorized_keeps_store_error() -> None:
    registry = _ProfileRegistry(username="employee", password="secret-pass")
    anonymous = _client(registry)
    try:
        with pytest.raises(CodeError) as caught:
            await anonymous.fetch_company_profile()
    finally:
        await anonymous.aclose()
    assert caught.value.body.code == "store.unauthorized"
    assert "store.hint.check_credentials" in caught.value.body.hints

    authorized = _client(registry, username="employee", password="secret-pass")
    try:
        artifact = await authorized.fetch_company_profile()
    finally:
        await authorized.aclose()
    assert artifact is not None and artifact.text == PROFILE_TEXT
