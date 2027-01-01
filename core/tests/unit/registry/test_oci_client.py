"""Клиент OCI Distribution: проверка шагов, каталог, публикация, скачивание (T-3.1.3)."""

from __future__ import annotations

import base64
import json
import logging
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from sbx_studio.registry import oci as oci_module
from sbx_studio.registry.oci import (
    OciRegistryClient,
    StepStatus,
    parse_link_next,
    parse_www_authenticate,
)
from sbx_studio.registry.oci_layout import (
    OCI_MANIFEST_MEDIA_TYPE,
    OciLayout,
    digest_bytes,
    parse_image_manifest,
)
from sbx_studio.registry.oci_passport import (
    ReleasePassport,
    config_labels,
    passport_to_labels,
)
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber

from .helpers import FakeRegistry, build_image_tar, make_image, write_raw_layout_tar

PREFIX = "/repository/sbx-templates"
ENDPOINT = "http://127.0.0.1:8083"


def labels_for(
    image: str = "demo",
    version: str = "1.0.0",
    *,
    size: int | None = 1200,
    created_at: str | None = "2026-12-18T10:00:00Z",
    title: str = "Demo",
) -> dict[str, str]:
    return passport_to_labels(
        ReleasePassport(
            schema=1,
            image=image,
            version=version,
            title=title,
            agent_kind="opencode",
            agent_release="1.0.0",
            server_port=8080,
            network_allow=["example.test"],
            env=["PATH"],
            provider="openai",
            certificates=["corp-root-ca"],
            sbx_version="0.56.0",
            library_schema=1,
            created_at=created_at,
            size=size,
            sha256="b" * 64,
        )
    )


def make_client(
    registry: FakeRegistry,
    *,
    endpoint: str = ENDPOINT,
    namespace: str = "sbx",
    path_prefix: str = "",
    username: str | None = None,
    password: str | None = None,
    page_size: int = 100,
    chunk_size: int = 8,
    scrubber: SecretScrubber | None = None,
) -> OciRegistryClient:
    http_client = httpx.AsyncClient(transport=httpx.MockTransport(registry.handler))
    return OciRegistryClient(
        endpoint,
        namespace=namespace,
        path_prefix=path_prefix,
        username=username,
        password=password,
        client=http_client,
        scrubber=scrubber,
        page_size=page_size,
        chunk_size=chunk_size,
    )


def basic_header(username: str, password: str) -> str:
    raw = f"{username}:{password}".encode()
    return "Basic " + base64.b64encode(raw).decode("ascii")


def code_of(error: CodeError) -> str:
    return error.body.code


def patch_ranges(request: httpx.Request) -> tuple[int, int]:
    start_raw, _, end_raw = request.headers["Content-Range"].partition("-")
    return int(start_raw), int(end_raw)


def test_auth_header_and_link_parsers() -> None:
    scheme, params = parse_www_authenticate(
        'Bearer realm="https://reg.example/token",service="reg",scope="repository:a:pull,push"',
    )
    assert scheme == "bearer"
    assert params == {
        "realm": "https://reg.example/token",
        "service": "reg",
        "scope": "repository:a:pull,push",
    }
    assert parse_www_authenticate('Basic realm="x"') == ("basic", {"realm": "x"})
    assert parse_www_authenticate(None) == ("", {})
    assert parse_link_next('<https://r/v2/_catalog?n=1&last=x>; rel="next"', "https://r/v2/") == (
        "https://r/v2/_catalog?n=1&last=x"
    )
    assert parse_link_next('</v2/tags/list?last=a>; rel="prev"', "https://r/v2/") is None
    assert (
        parse_link_next(
            '</v2/repo/tags/list?n=2>; rel="prev", </v2/repo/tags/list?last=b&n=2>; rel=next',
            "https://r/v2/repo/tags/list",
        )
        == "https://r/v2/repo/tags/list?last=b&n=2"
    )


async def test_check_steps_ok_dns_tls_auth_catalog_basic(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX, username="deploy", password="secret-pass")
    registry.catalog = ["sbx/demo"]
    client = make_client(
        registry,
        endpoint="https://127.0.0.1:8443",
        username="deploy",
        password="secret-pass",
        path_prefix=PREFIX,
    )
    steps = await client.check_steps()
    assert [step.name for step in steps] == ["dns", "tls", "auth", "catalog"]
    assert all(step.status == StepStatus.OK for step in steps)
    assert [step.code for step in steps] == [
        "store.step.dns_ok",
        "store.step.tls_ok",
        "store.step.auth_ok",
        "store.step.catalog_ok",
    ]
    assert all(step.error is None for step in steps)
    # Сырой запрос GET /v2/ шёл без Authorization, затем с Basic.
    v2_requests = [r for r in registry.requests if r.url.path.endswith("/v2/")]
    assert len(v2_requests) >= 2
    assert "Authorization" not in v2_requests[0].headers
    assert v2_requests[1].headers["Authorization"] == basic_header("deploy", "secret-pass")
    assert registry.token_requests == []


async def test_check_steps_anonymous_401_is_requires_auth_healthy(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX, username="deploy", password="secret-pass")
    client = make_client(registry, path_prefix=PREFIX)
    steps = await client.check_steps()
    by_name = {step.name: step for step in steps}
    assert by_name["dns"].status == StepStatus.OK
    assert by_name["tls"].status == StepStatus.OK
    assert by_name["tls"].code == "store.step.tls_plain_http"
    assert by_name["auth"].status == StepStatus.REQUIRES_AUTH
    assert by_name["auth"].code == "store.step.auth_required"
    assert by_name["auth"].hint == "store.hint.add_credentials"
    assert by_name["catalog"].status == StepStatus.SKIPPED
    assert by_name["catalog"].code == "store.step.skipped"


async def test_check_steps_plain_http_non_loopback_requires_https(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """HTTP без TLS не на loopback: шаг tls объясняет, что нужен HTTPS (FR-REG-16)."""
    registry = FakeRegistry(prefix=PREFIX)
    monkeypatch.setattr(oci_module, "resolve_host", lambda host, port: ["93.184.216.34"])
    client = make_client(
        registry,
        endpoint="http://registry.example:8080",
        path_prefix=PREFIX,
    )
    steps = await client.check_steps()
    by_name = {step.name: step for step in steps}
    assert by_name["dns"].status == StepStatus.OK
    assert by_name["tls"].status == StepStatus.FAILED
    assert by_name["tls"].code == "store.step.tls_plain_http_insecure"
    assert by_name["tls"].hint == "store.hint.use_https"
    assert by_name["auth"].status == StepStatus.SKIPPED
    assert by_name["auth"].code == "store.step.skipped"
    assert by_name["catalog"].status == StepStatus.SKIPPED
    assert by_name["catalog"].code == "store.step.skipped"
    assert len(registry.requests) == 1
    assert registry.requests[0].url.path.endswith("/v2/")
    assert "Authorization" not in registry.requests[0].headers
    assert registry.token_requests == []


async def test_check_steps_anonymous_200_but_catalog_401_requires_auth(
    tmp_path: Path,
) -> None:
    registry = FakeRegistry(prefix=PREFIX, username="deploy", password="secret-pass")
    registry.allow_v2_without_auth = True

    def override(request: httpx.Request) -> httpx.Response | None:
        if request.url.path.endswith("/_catalog"):
            return httpx.Response(401, headers={"WWW-Authenticate": 'Basic realm="fake"'})
        return None

    registry.override = override
    client = make_client(registry, path_prefix=PREFIX)
    steps = await client.check_steps()
    by_name = {step.name: step for step in steps}
    assert by_name["auth"].status == StepStatus.OK
    assert by_name["catalog"].status == StepStatus.REQUIRES_AUTH
    assert by_name["catalog"].code == "store.step.auth_required"
    assert by_name["catalog"].hint == "store.hint.add_credentials"


async def test_check_steps_credentials_rejected(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX, username="deploy", password="right-pass")
    client = make_client(
        registry,
        path_prefix=PREFIX,
        username="deploy",
        password="wrong-pass",
    )
    steps = await client.check_steps()
    by_name = {step.name: step for step in steps}
    assert by_name["auth"].status == StepStatus.FAILED
    assert by_name["auth"].code == "store.step.auth_failed"
    assert by_name["auth"].hint == "store.hint.check_credentials"
    assert by_name["catalog"].status == StepStatus.SKIPPED
    assert "wrong-pass" not in (by_name["auth"].error or "")


async def test_check_steps_dns_failure_skips_rest(monkeypatch: pytest.MonkeyPatch) -> None:
    registry = FakeRegistry(prefix=PREFIX)

    def fail_resolve(host: str, port: int) -> list[str]:
        raise OSError(f"cannot resolve {host}")

    monkeypatch.setattr(oci_module, "resolve_host", fail_resolve)
    client = make_client(registry, endpoint="https://registry.example:8443", path_prefix=PREFIX)
    steps = await client.check_steps()
    assert [step.name for step in steps] == ["dns", "tls", "auth", "catalog"]
    assert steps[0].status == StepStatus.FAILED
    assert steps[0].code == "store.step.dns_failed"
    assert steps[0].hint == "store.hint.check_endpoint_network"
    assert all(step.status == StepStatus.SKIPPED for step in steps[1:])
    assert registry.requests == []


def raise_timeout(request: httpx.Request) -> httpx.Response | None:
    raise httpx.ReadTimeout("slow")


async def test_check_steps_tls_failure_and_channel_502() -> None:
    registry = FakeRegistry(prefix=PREFIX)

    def tls_failure(request: httpx.Request) -> httpx.Response | None:
        raise httpx.ConnectError("[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed")

    registry.override = tls_failure
    client = make_client(registry, endpoint="https://127.0.0.1:8443", path_prefix=PREFIX)
    steps = await client.check_steps()
    by_name = {step.name: step for step in steps}
    assert by_name["tls"].status == StepStatus.FAILED
    assert by_name["tls"].code == "store.step.tls_failed"
    assert by_name["tls"].hint == "store.hint.check_certificate"
    assert by_name["auth"].status == StepStatus.SKIPPED
    assert by_name["catalog"].status == StepStatus.SKIPPED

    registry.override = lambda request: httpx.Response(502, text="Bad Gateway")
    client = make_client(registry, endpoint="https://127.0.0.1:8443", path_prefix=PREFIX)
    steps = await client.check_steps()
    by_name = {step.name: step for step in steps}
    assert by_name["tls"].status == StepStatus.OK
    assert by_name["catalog"].status == StepStatus.FAILED
    assert by_name["catalog"].code == "store.step.channel_failed"
    assert by_name["catalog"].hint == "store.hint.check_proxy"

    registry.override = raise_timeout
    client = make_client(registry, endpoint="https://127.0.0.1:8443", path_prefix=PREFIX)
    steps = await client.check_steps()
    by_name = {step.name: step for step in steps}
    assert by_name["tls"].status == StepStatus.FAILED
    assert by_name["tls"].code == "store.step.channel_failed"
    assert by_name["tls"].hint == "store.hint.check_proxy"


async def test_publish_basic_prefix_chunks_progress_and_manifest(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX, username="deploy", password="secret-pass")
    image = make_image(labels=labels_for(), layers=[b"A" * 25, b"B" * 13])
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)
    progress: list[tuple[int, int | None]] = []
    client = make_client(
        registry,
        path_prefix=PREFIX,
        username="deploy",
        password="secret-pass",
        chunk_size=8,
    )
    result = await client.publish(
        tar_path,
        "demo",
        "1.0.0",
        progress=lambda done, total: progress.append((done, total)),
    )
    expected_total = (
        len(image.manifest_bytes) + len(image.config_bytes) + sum(map(len, image.layers))
    )
    assert result.image == "demo"
    assert result.version == "1.0.0"
    assert result.tag == "1.0.0"
    assert result.repository == "sbx/demo"
    assert result.digest == image.manifest_digest
    assert result.size == expected_total
    assert result.url == "127.0.0.1:8083/repository/sbx-templates/sbx/demo:1.0.0"
    assert result.manifest_media_type == OCI_MANIFEST_MEDIA_TYPE
    assert result.uploaded_blobs == 3
    assert result.skipped_blobs == 0
    assert registry.manifests[("sbx/demo", "1.0.0")][0] == image.manifest_bytes
    assert registry.manifests[("sbx/demo", "1.0.0")][1] == OCI_MANIFEST_MEDIA_TYPE
    assert registry.blobs[image.config_digest] == image.config_bytes
    assert registry.blobs[image.layer_digests[0]] == image.layers[0]
    assert registry.blobs[image.layer_digests[1]] == image.layers[1]

    assert all(PREFIX in request.url.path for request in registry.requests)
    assert all(
        request.headers.get("Authorization") == basic_header("deploy", "secret-pass")
        for request in registry.requests
    )
    assert registry.token_requests == []
    patches = [request for request in registry.requests if request.method == "PATCH"]
    assert len(patches) >= 6
    assert any(start > 0 for start, _ in map(patch_ranges, patches))
    final_puts = [
        request
        for request in registry.requests
        if request.method == "PUT" and "/blobs/uploads/" in request.url.path
    ]
    assert len(final_puts) == 3
    for request in final_puts:
        query = parse_qs(urlsplit(str(request.url)).query)
        assert "_state" in query
        assert query["digest"][0].startswith("sha256:")
    manifest_put = [
        request
        for request in registry.requests
        if request.method == "PUT" and "/manifests/" in request.url.path
    ]
    assert len(manifest_put) == 1
    assert manifest_put[0].headers["Content-Type"] == OCI_MANIFEST_MEDIA_TYPE

    assert progress
    assert progress[0] == (0, expected_total)
    assert progress[-1] == (expected_total, expected_total)
    assert all(total == expected_total for _, total in progress)
    dones = [done for done, _ in progress]
    assert dones == sorted(dones)
    assert len(progress) <= 20  # троттлинг ~10 раз/с


async def test_publish_with_passport_merges_labels_and_recomputes_digests(
    tmp_path: Path,
) -> None:
    """Паспорт публикуется подписями конфигурации: метки сливаются, digest пересчитан."""
    registry = FakeRegistry(prefix=PREFIX)
    image = make_image(
        labels={
            "org.opencontainers.image.title": "demo",
            "io.sbx-studio.image": "old",
            "io.sbx-studio.custom": "keep",
        },
        layers=[b"layer-one"],
    )
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)
    passport = ReleasePassport(
        schema=1,
        image="demo",
        version="1.0.0",
        title="Demo",
        agent_kind="opencode",
        agent_release="1.2.3",
        server_port=8080,
        network_allow=["example.test"],
        env=["PATH"],
        provider="openai",
        certificates=["corp-ca"],
        sbx_version="0.56.0",
        library_schema=1,
        created_at="2026-12-18T10:00:00.000Z",
        size=1200,
        sha256="b" * 64,
    )
    client = make_client(registry, path_prefix=PREFIX, chunk_size=8)
    progress: list[tuple[int, int | None]] = []

    result = await client.publish(
        tar_path,
        "demo",
        "1.0.0",
        passport=passport,
        progress=lambda done, total: progress.append((done, total)),
    )

    stored_manifest, media_type = registry.manifests[("sbx/demo", "1.0.0")]
    assert media_type == OCI_MANIFEST_MEDIA_TYPE
    assert digest_bytes(stored_manifest) == result.digest
    manifest_data, config_desc, _layers = parse_image_manifest(stored_manifest)
    assert manifest_data["config"]["digest"] == config_desc.digest
    config_blob = registry.blobs[config_desc.digest]
    assert digest_bytes(config_blob) == config_desc.digest
    labels = config_labels(json.loads(config_blob))
    assert labels["org.opencontainers.image.title"] == "demo"
    assert labels["io.sbx-studio.custom"] == "keep"
    assert labels["io.sbx-studio.image"] == "demo"
    assert labels["io.sbx-studio.version"] == "1.0.0"
    assert labels["io.sbx-studio.server.port"] == "8080"
    assert labels["io.sbx-studio.network.allow"] == '["example.test"]'
    assert labels["io.sbx-studio.size"] == "1200"
    # Старый config-блоб не загружается; загружены новый config и слой.
    assert image.config_digest not in registry.blobs
    assert image.layer_digests[0] in registry.blobs
    assert result.uploaded_blobs == 2
    assert result.skipped_blobs == 0
    expected_total = len(stored_manifest) + len(config_blob) + len(image.layers[0])
    assert result.size == expected_total
    assert progress[0] == (0, expected_total)
    assert progress[-1] == (expected_total, expected_total)
    assert result.url == "127.0.0.1:8083/repository/sbx-templates/sbx/demo:1.0.0"

    fetched = await client.fetch("demo", "1.0.0", tmp_path / "fetched.tar")
    assert fetched.passport == passport
    assert fetched.digest == result.digest


async def test_publish_skips_existing_blobs_by_head(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    image = make_image(labels=labels_for(), layers=[b"one-layer"])
    registry.blobs[image.config_digest] = image.config_bytes
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)
    client = make_client(registry, path_prefix=PREFIX, chunk_size=64)
    result = await client.publish(tar_path, "demo", "1.0.0")
    assert result.skipped_blobs == 1
    assert result.uploaded_blobs == 1
    head_config = [
        request
        for request in registry.requests
        if request.method == "HEAD" and image.config_digest in request.url.path
    ]
    assert len(head_config) == 1
    upload_posts = [
        request
        for request in registry.requests
        if request.method == "POST" and request.url.path.endswith("/blobs/uploads/")
    ]
    assert len(upload_posts) == 1


@pytest.mark.parametrize("patch_status", [405, 501])
async def test_publish_falls_back_to_monolithic_upload_without_patch(
    tmp_path: Path, patch_status: int
) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    registry.patch_rejection = patch_status
    image = make_image(labels=labels_for(), layers=[b"fallback-layer"])
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)
    client = make_client(registry, path_prefix=PREFIX, chunk_size=4)

    result = await client.publish(tar_path, "demo", "1.0.0")

    assert result.digest == image.manifest_digest
    assert result.uploaded_blobs == 2
    assert registry.blobs[image.config_digest] == image.config_bytes
    assert registry.blobs[image.layer_digests[0]] == image.layers[0]
    monolithic = [
        request
        for request in registry.requests
        if request.method == "POST"
        and request.url.path.endswith("/blobs/uploads/")
        and "digest" in request.url.params
    ]
    assert len(monolithic) == 2
    patches = [request for request in registry.requests if request.method == "PATCH"]
    assert len(patches) == 2
    assert not [
        request
        for request in registry.requests
        if request.method == "PUT" and "/blobs/uploads/" in request.url.path
    ]


@pytest.mark.parametrize("patch_status", [405, 501])
async def test_publish_monolithic_fallback_failure_keeps_patch_error(
    tmp_path: Path, patch_status: int
) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    registry.patch_rejection = patch_status
    registry.monolithic_rejection = 500
    image = make_image(labels=labels_for(), layers=[b"fallback-layer"])
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)
    client = make_client(registry, path_prefix=PREFIX, chunk_size=4)

    with pytest.raises(CodeError) as error:
        await client.publish(tar_path, "demo", "1.0.0")

    assert code_of(error.value) == "store.transfer_failed"
    assert error.value.body.params["status"] == patch_status
    assert error.value.body.params["operation"] == "blob upload"


async def test_publish_patch_fallback_respects_cancellation(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    registry.patch_rejection = 405
    cancelled = {"value": False}

    def mark_cancelled(request: httpx.Request) -> httpx.Response | None:
        if request.method == "PATCH":
            cancelled["value"] = True
        return None

    registry.override = mark_cancelled
    image = make_image(labels=labels_for(), layers=[b"fallback-layer"])
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)
    client = make_client(registry, path_prefix=PREFIX, chunk_size=4)

    with pytest.raises(CodeError) as error:
        await client.publish(
            tar_path,
            "demo",
            "1.0.0",
            is_cancelled=lambda: cancelled["value"],
        )

    assert code_of(error.value) == "store.transfer_cancelled"
    assert not [
        request
        for request in registry.requests
        if request.method == "POST"
        and request.url.path.endswith("/blobs/uploads/")
        and "digest" in request.url.params
    ]


async def test_publish_resumes_after_dropped_connection_via_head(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    image = make_image(labels=labels_for(), layers=[b"layer-a", b"layer-b"])
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)
    dropped = {"yes": False}

    def override(request: httpx.Request) -> httpx.Response | None:
        if (
            not dropped["yes"]
            and request.method == "POST"
            and request.url.path.endswith("/blobs/uploads/")
            and len(registry.blobs) == 1
        ):
            dropped["yes"] = True
            raise httpx.ConnectTimeout("connection dropped")
        return None

    registry.override = override
    client = make_client(registry, path_prefix=PREFIX, chunk_size=64)
    with pytest.raises(CodeError) as error:
        await client.publish(tar_path, "demo", "1.0.0")
    assert code_of(error.value) == "store.unreachable"
    assert image.config_digest in registry.blobs

    registry.override = None
    result = await client.publish(tar_path, "demo", "1.0.0")
    assert result.digest == image.manifest_digest
    assert result.skipped_blobs == 1
    assert result.uploaded_blobs == 2
    assert registry.manifests[("sbx/demo", "1.0.0")][0] == image.manifest_bytes


async def test_publish_cancellation_between_chunks(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    image = make_image(labels=labels_for(), layers=[b"X" * 50])
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)
    cancelled = {"value": False}

    def override(request: httpx.Request) -> httpx.Response | None:
        if request.method == "PATCH":
            cancelled["value"] = True
        return None

    registry.override = override
    client = make_client(registry, path_prefix=PREFIX, chunk_size=4)
    with pytest.raises(CodeError) as error:
        await client.publish(
            tar_path,
            "demo",
            "1.0.0",
            is_cancelled=lambda: cancelled["value"],
        )
    assert code_of(error.value) == "store.transfer_cancelled"
    assert ("sbx/demo", "1.0.0") not in registry.manifests
    assert sum(1 for request in registry.requests if request.method == "PATCH") == 1

    immediate = FakeRegistry(prefix=PREFIX)
    client = make_client(immediate, path_prefix=PREFIX)
    with pytest.raises(CodeError) as immediate_error:
        await client.publish(
            tar_path,
            "demo",
            "1.0.0",
            is_cancelled=lambda: True,
        )
    assert code_of(immediate_error.value) == "store.transfer_cancelled"
    assert immediate.requests == []


async def test_publish_basic_errors_401_403_500_timeout(tmp_path: Path) -> None:
    image = make_image(labels=labels_for(), layers=[b"layer"])
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)

    wrong = FakeRegistry(prefix=PREFIX, username="deploy", password="right-secret")
    client = make_client(
        wrong,
        path_prefix=PREFIX,
        username="deploy",
        password="wrong-secret",
    )
    with pytest.raises(CodeError) as unauthorized:
        await client.publish(tar_path, "demo", "1.0.0")
    assert code_of(unauthorized.value) == "store.unauthorized"
    assert "store.hint.check_credentials" in unauthorized.value.body.hints
    assert "wrong-secret" not in unauthorized.value.body.technical
    assert "right-secret" not in unauthorized.value.body.technical

    forbidden = FakeRegistry(prefix=PREFIX)

    def forbid_manifest(request: httpx.Request) -> httpx.Response | None:
        if request.method == "PUT" and "/manifests/" in request.url.path:
            return httpx.Response(403, text="forbidden")
        return None

    forbidden.override = forbid_manifest
    client = make_client(forbidden, path_prefix=PREFIX, chunk_size=64)
    with pytest.raises(CodeError) as forbidden_error:
        await client.publish(tar_path, "demo", "1.0.0")
    assert code_of(forbidden_error.value) == "store.unauthorized"
    assert forbidden_error.value.body.params["status"] == 403

    broken = FakeRegistry(prefix=PREFIX)

    def fail_upload(request: httpx.Request) -> httpx.Response | None:
        if request.method == "POST" and request.url.path.endswith("/blobs/uploads/"):
            return httpx.Response(500, text="upload broken")
        return None

    broken.override = fail_upload
    client = make_client(broken, path_prefix=PREFIX)
    with pytest.raises(CodeError) as transfer_error:
        await client.publish(tar_path, "demo", "1.0.0")
    assert code_of(transfer_error.value) == "store.transfer_failed"
    assert transfer_error.value.body.params["status"] == 500

    timeout_registry = FakeRegistry(prefix=PREFIX)

    def timeout(request: httpx.Request) -> httpx.Response | None:
        if request.method == "HEAD":
            raise httpx.ReadTimeout("read timed out")
        return None

    timeout_registry.override = timeout
    client = make_client(timeout_registry, path_prefix=PREFIX)
    with pytest.raises(CodeError) as timeout_error:
        await client.publish(tar_path, "demo", "1.0.0")
    assert code_of(timeout_error.value) == "store.unreachable"
    assert timeout_error.value.body.params["reason"] == "ReadTimeout"


async def test_publish_manifest_digest_mismatch(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    registry.manifest_digest_override = "sha256:" + "0" * 64
    image = make_image(labels=labels_for(), layers=[b"layer"])
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)
    client = make_client(registry, path_prefix=PREFIX)
    with pytest.raises(CodeError) as error:
        await client.publish(tar_path, "demo", "1.0.0")
    assert code_of(error.value) == "store.digest_mismatch"
    assert error.value.body.params["expected"] == image.manifest_digest
    assert error.value.body.params["actual"] == registry.manifest_digest_override
    assert error.value.body.params["manifestSent"] is True


async def test_publish_verifies_local_blob_before_sending(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    image = make_image(labels=labels_for(), layers=[b"good-layer"])
    tar_path = write_raw_layout_tar(
        tmp_path / "corrupt.tar",
        manifest_bytes=image.manifest_bytes,
        config_bytes=image.config_bytes,
        layers={},
        legacy=False,
        stored_layers={image.layer_digests[0]: b"tampered-layer"},
    )
    # write_raw_layout_tar кладёт конфиг под его digest, а слой — под нужным путём.
    # Убедимся, что манифест ссылается на слой, и подменим содержимое вручную.
    client = make_client(registry, path_prefix=PREFIX)
    with pytest.raises(CodeError) as error:
        await client.publish(tar_path, "demo", "1.0.0")
    assert code_of(error.value) == "store.digest_mismatch"
    upload_posts = [
        request
        for request in registry.requests
        if request.method == "POST" and request.url.path.endswith("/blobs/uploads/")
    ]
    assert len(upload_posts) == 1  # конфиг ушёл, слой отклонён до отправки
    assert image.config_digest in registry.blobs
    assert image.layer_digests[0] not in registry.blobs


async def test_publish_invalid_layout_hides_local_path(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    hidden = tmp_path / "USERNAME_HIDDEN" / "missing.tar"
    hidden.parent.mkdir()
    client = make_client(registry, path_prefix=PREFIX)
    with pytest.raises(CodeError) as error:
        await client.publish(hidden, "demo", "1.0.0")
    assert code_of(error.value) == "store.invalid_layout"
    assert "USERNAME_HIDDEN" not in error.value.body.technical
    assert str(tmp_path) not in error.value.body.technical
    assert registry.requests == []


async def test_publish_bearer_flow_and_secret_scrubbing(
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    password = "Bearer-Password-Secret-987"
    registry = FakeRegistry(
        prefix=PREFIX,
        username="deploy",
        password=password,
        bearer=True,
    )
    image = make_image(labels=labels_for(), layers=[b"layer"])
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)
    scrubber = SecretScrubber()
    client = make_client(
        registry,
        path_prefix=PREFIX,
        username="deploy",
        password=password,
        scrubber=scrubber,
        chunk_size=64,
    )
    caplog.set_level(logging.DEBUG, logger="sbx_studio.registry.oci")
    result = await client.publish(tar_path, "demo", "1.0.0")
    assert result.digest == image.manifest_digest
    assert len(registry.token_requests) == 1
    token_request = registry.token_requests[0]
    assert token_request.headers["Authorization"] == basic_header("deploy", password)
    assert registry.last_token_query is not None
    assert "service" in registry.last_token_query
    bearer_requests = [
        request
        for request in registry.requests
        if request.headers.get("Authorization") == f"Bearer {registry.token}"
    ]
    assert bearer_requests
    assert password not in repr(client)
    assert registry.token not in repr(client)
    assert str(client) != password
    assert password not in (caplog.text or "")
    assert registry.token not in (caplog.text or "")

    # Ошибка после получения токена: тело ответа с паролем и токеном скрывается.
    def reject_manifest(request: httpx.Request) -> httpx.Response | None:
        if request.method == "PUT" and "/manifests/" in request.url.path:
            return httpx.Response(500, text=f"rejected {password} {registry.token}")
        return None

    registry.override = reject_manifest
    with pytest.raises(CodeError) as error:
        await client.publish(tar_path, "demo", "2.0.0")
    assert code_of(error.value) == "store.transfer_failed"
    technical = error.value.body.technical
    assert password not in technical
    assert registry.token not in technical
    assert "***" in technical
    assert password not in repr(client)
    assert registry.token not in repr(client)


async def test_publish_bearer_token_failure_hides_password(tmp_path: Path) -> None:
    password = "Wrong-Bearer-Password-123"
    registry = FakeRegistry(
        prefix=PREFIX,
        username="deploy",
        password="right-bearer-password",
        bearer=True,
    )
    image = make_image(labels=labels_for(), layers=[b"layer"])
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)
    client = make_client(
        registry,
        path_prefix=PREFIX,
        username="deploy",
        password=password,
    )
    with pytest.raises(CodeError) as error:
        await client.publish(tar_path, "demo", "1.0.0")
    assert code_of(error.value) == "store.unauthorized"
    assert password not in error.value.body.technical
    assert "right-bearer-password" not in error.value.body.technical
    assert password not in repr(client)
    assert registry.token not in repr(client)


async def test_fetch_builds_layout_tar_with_progress_and_passport(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX, username="deploy", password="secret-pass")
    image = make_image(
        labels=labels_for(image="demo", version="1.2.3", size=4321),
        layers=[b"layer-one" * 20, b"layer-two"],
        created="2026-12-18T11:22:33Z",
    )
    digest = registry.seed_image("demo", "1.2.3", image)
    dest = tmp_path / "demo-1.2.3.tar"
    progress: list[tuple[int, int | None]] = []
    client = make_client(
        registry,
        path_prefix=PREFIX,
        username="deploy",
        password="secret-pass",
        chunk_size=16,
    )
    result = await client.fetch(
        "demo",
        "1.2.3",
        dest,
        progress=lambda done, total: progress.append((done, total)),
    )
    expected_total = (
        len(image.manifest_bytes) + len(image.config_bytes) + sum(map(len, image.layers))
    )
    assert result.image == "demo"
    assert result.version == "1.2.3"
    assert result.tag == "1.2.3"
    assert result.repository == "sbx/demo"
    assert result.digest == digest == image.manifest_digest
    assert result.size == expected_total
    assert result.tar_size == dest.stat().st_size
    assert result.passport is not None
    assert result.passport.image == "demo"
    assert result.passport.version == "1.2.3"
    assert result.passport.size == 4321
    assert result.passport.network_allow == ["example.test"]
    assert result.labels["io.sbx-studio.image"] == "demo"
    assert dest.exists()
    assert list(tmp_path.glob("*.part")) == []

    with OciLayout(dest) as layout:
        assert layout.manifest_digest == image.manifest_digest
        assert layout.manifest_media_type == OCI_MANIFEST_MEDIA_TYPE
        assert layout.config.digest == image.config_digest
        assert layout.config_bytes == image.config_bytes
        assert layout.layers[0].digest == image.layer_digests[0]
        assert layout.read_blob(image.layer_digests[0]) == image.layers[0]
        assert layout.read_blob(image.layer_digests[1]) == image.layers[1]
        assert layout.legacy_tags == ("demo:1.2.3",)
        assert layout.config_data["config"]["Labels"]["io.sbx-studio.title"] == "Demo"

    assert progress
    assert progress[0] == (0, None)
    assert progress[-1] == (expected_total, expected_total)
    totals_after_manifest = [total for _, total in progress[1:]]
    assert all(total in (None, expected_total) for total in totals_after_manifest)
    dones = [done for done, _ in progress]
    assert dones == sorted(dones)
    assert all(PREFIX in request.url.path for request in registry.requests)


async def test_fetch_missing_release_404(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    client = make_client(registry, path_prefix=PREFIX)
    dest = tmp_path / "missing.tar"
    with pytest.raises(CodeError) as error:
        await client.fetch("demo", "9.9.9", dest)
    assert code_of(error.value) == "store.release_not_found"
    assert error.value.body.params["image"] == "demo"
    assert error.value.body.params["version"] == "9.9.9"
    assert not dest.exists()
    assert list(tmp_path.glob("*.part")) == []


async def test_fetch_digest_mismatch_and_cleanup_keeps_old_destination(
    tmp_path: Path,
) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    image = make_image(labels=labels_for(), layers=[b"layer-content"])
    registry.seed_image("demo", "1.0.0", image)
    stats = registry.blobs[image.layer_digests[0]]
    registry.blobs[image.layer_digests[0]] = b"x" * len(stats)  # та же длина, другой хеш
    dest = tmp_path / "out.tar"
    dest.write_bytes(b"old-content")
    client = make_client(registry, path_prefix=PREFIX, chunk_size=16)
    with pytest.raises(CodeError) as error:
        await client.fetch("demo", "1.0.0", dest)
    assert code_of(error.value) == "store.digest_mismatch"
    assert dest.read_bytes() == b"old-content"
    assert list(tmp_path.glob("*.part")) == []

    registry2 = FakeRegistry(prefix=PREFIX)
    image2 = make_image(labels=labels_for(), layers=[b"layer-content"])
    registry2.seed_image("demo", "1.0.0", image2)
    registry2.blobs[image2.config_digest] = b"broken"
    client2 = make_client(registry2, path_prefix=PREFIX)
    new_dest = tmp_path / "new.tar"
    with pytest.raises(CodeError) as config_error:
        await client2.fetch("demo", "1.0.0", new_dest)
    assert code_of(config_error.value) == "store.digest_mismatch"
    assert not new_dest.exists()
    assert list(tmp_path.glob("*.part")) == []


async def test_fetch_manifest_header_digest_mismatch(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    image = make_image(labels=labels_for(), layers=[b"layer"])
    registry.seed_image("demo", "1.0.0", image)

    def wrong_header(request: httpx.Request) -> httpx.Response | None:
        if request.method == "GET" and "/manifests/" in request.url.path:
            return httpx.Response(
                200,
                content=image.manifest_bytes,
                headers={
                    "Content-Type": OCI_MANIFEST_MEDIA_TYPE,
                    "Docker-Content-Digest": "sha256:" + "0" * 64,
                },
            )
        return None

    registry.override = wrong_header
    client = make_client(registry, path_prefix=PREFIX)
    with pytest.raises(CodeError) as error:
        await client.fetch("demo", "1.0.0", tmp_path / "out.tar")
    assert code_of(error.value) == "store.digest_mismatch"


async def test_fetch_cancellation_removes_temp_file(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    image = make_image(labels=labels_for(), layers=[b"layer" * 100])
    registry.seed_image("demo", "1.0.0", image)
    cancelled = {"value": False}

    def flip_on_layer(request: httpx.Request) -> httpx.Response | None:
        if request.method == "GET" and image.layer_digests[0] in request.url.path:
            cancelled["value"] = True
        return None

    registry.override = flip_on_layer
    dest = tmp_path / "cancelled.tar"
    client = make_client(registry, path_prefix=PREFIX)
    with pytest.raises(CodeError) as error:
        await client.fetch(
            "demo",
            "1.0.0",
            dest,
            is_cancelled=lambda: cancelled["value"],
        )
    assert code_of(error.value) == "store.transfer_cancelled"
    assert not dest.exists()
    assert list(tmp_path.glob("*.part")) == []


async def test_fetch_http_errors(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX, username="deploy", password="secret-pass")
    image = make_image(labels=labels_for(), layers=[b"layer"])
    registry.seed_image("demo", "1.0.0", image)
    client = make_client(registry, path_prefix=PREFIX)
    with pytest.raises(CodeError) as unauthorized:
        await client.fetch("demo", "1.0.0", tmp_path / "a.tar")
    assert code_of(unauthorized.value) == "store.unauthorized"

    registry.override = lambda request: httpx.Response(500, text="broken")
    client = make_client(registry, path_prefix=PREFIX)
    with pytest.raises(CodeError) as failed:
        await client.fetch("demo", "1.0.0", tmp_path / "b.tar")
    assert code_of(failed.value) == "store.transfer_failed"

    registry.override = raise_timeout
    client = make_client(registry, path_prefix=PREFIX)
    with pytest.raises(CodeError) as timeout:
        await client.fetch("demo", "1.0.0", tmp_path / "c.tar")
    assert code_of(timeout.value) == "store.unreachable"


async def test_list_releases_paginated_and_skips_unlabeled(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    example = make_image(
        labels=labels_for(image="demo", version="1.0.0", size=1000, title="First"),
        layers=[b"demo-layer-1"],
    )
    second = make_image(
        labels=labels_for(image="demo", version="1.1.0", size=2000, title="Second"),
        layers=[b"demo-layer-2"],
    )
    unlabeled = make_image(labels={}, layers=[b"plain-layer"])
    other = make_image(
        labels=labels_for(image="foreign", version="9.0.0", size=9000),
        layers=[b"foreign-layer"],
    )
    registry.seed_image("demo", "1.0.0", example)
    registry.seed_image("demo", "1.1.0", second)
    registry.seed_image("unlabeled", "0.1.0", unlabeled)
    registry.seed_image("foreign", "9.0.0", other, namespace="other")
    registry.catalog.sort()

    client = make_client(registry, path_prefix=PREFIX, page_size=1)
    releases = await client.list_releases("sbx")
    assert [release.image for release in releases] == ["demo", "demo"]
    assert [release.version for release in releases] == ["1.0.0", "1.1.0"]
    assert [release.tag for release in releases] == ["1.0.0", "1.1.0"]
    assert releases[0].digest == example.manifest_digest
    assert releases[0].size == 1000
    assert releases[0].created_at == "2026-12-18T10:00:00Z"
    assert releases[0].title == "First"
    assert releases[0].repository == "sbx/demo"
    assert releases[0].passport.agent_kind == "opencode"
    assert releases[1].size == 2000
    assert all(release.repository.startswith("sbx/") for release in releases)
    # Пагинация Link сработала и для каталога, и для тегов.
    catalog_calls = [r for r in registry.requests if r.url.path.endswith("/_catalog")]
    assert len(catalog_calls) > 1
    tag_calls = [r for r in registry.requests if "/tags/list" in r.url.path]
    assert len(tag_calls) > 1
    assert all(PREFIX in request.url.path for request in registry.requests)

    assert await client.list_releases("other")  # чужое пространство доступно явно
    assert len(await client.list_releases("other")) == 1


async def test_list_releases_reports_progress_per_repository() -> None:
    registry = FakeRegistry(prefix=PREFIX)
    for name in ("alpha", "beta", "gamma"):
        image = make_image(
            labels=labels_for(image=name, version="1.0.0"),
            layers=[name.encode()],
        )
        registry.seed_image(name, "1.0.0", image)
    registry.catalog.sort()
    client = make_client(registry, path_prefix=PREFIX)
    progress: list[tuple[int, int | None]] = []

    releases = await client.list_releases(
        "sbx",
        on_progress=lambda count, total: progress.append((count, total)),
    )

    assert [release.repository for release in releases] == [
        "sbx/alpha",
        "sbx/beta",
        "sbx/gamma",
    ]
    assert progress == [(1, 3), (2, 3), (3, 3)]


async def test_list_releases_empty_catalog_returns_empty(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    client = make_client(registry, path_prefix=PREFIX)
    assert await client.list_releases("sbx") == []
    assert await client.list_releases(None) == []


async def test_list_releases_errors(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    client = make_client(registry, path_prefix=PREFIX)
    registry.override = lambda request: httpx.Response(500, text="catalog broken")
    with pytest.raises(CodeError) as failed:
        await client.list_releases("sbx")
    assert code_of(failed.value) == "store.catalog_failed"
    assert failed.value.body.params["status"] == 500

    def raise_connect_timeout(request: httpx.Request) -> httpx.Response | None:
        raise httpx.ConnectTimeout("slow")

    registry.override = raise_connect_timeout
    client = make_client(registry, path_prefix=PREFIX)
    with pytest.raises(CodeError) as timeout:
        await client.list_releases("sbx")
    assert code_of(timeout.value) == "store.unreachable"

    private = FakeRegistry(prefix=PREFIX, username="deploy", password="secret-pass")
    client = make_client(private, path_prefix=PREFIX)
    with pytest.raises(CodeError) as unauthorized:
        await client.list_releases("sbx")
    assert code_of(unauthorized.value) == "store.unauthorized"


async def test_list_releases_stops_when_cancelled_after_first_repository() -> None:
    registry = FakeRegistry(prefix=PREFIX)
    first = make_image(labels=labels_for(image="demo", version="1.0.0"), layers=[b"first"])
    second = make_image(labels=labels_for(image="other", version="2.0.0"), layers=[b"second"])
    registry.seed_image("demo", "1.0.0", first)
    registry.seed_image("other", "2.0.0", second)
    registry.catalog.sort()
    client = make_client(registry, path_prefix=PREFIX)

    def is_cancelled() -> bool:
        return any("/manifests/" in request.url.path for request in registry.requests)

    with pytest.raises(CodeError) as error:
        await client.list_releases("sbx", is_cancelled=is_cancelled)

    assert code_of(error.value) == "store.transfer_cancelled"
    tag_requests = [r for r in registry.requests if "/tags/list" in r.url.path]
    manifest_requests = [r for r in registry.requests if "/manifests/" in r.url.path]
    assert [r.url.path for r in tag_requests] == [f"{PREFIX}/v2/sbx/demo/tags/list"]
    assert [r.url.path for r in manifest_requests] == [f"{PREFIX}/v2/sbx/demo/manifests/1.0.0"]


async def test_list_releases_checks_cancellation_between_catalog_pages() -> None:
    registry = FakeRegistry(prefix=PREFIX)
    image = make_image(labels=labels_for(image="demo", version="1.0.0"), layers=[b"layer"])
    registry.seed_image("demo", "1.0.0", image)
    registry.seed_image("other", "2.0.0", image)
    registry.catalog.sort()
    client = make_client(registry, path_prefix=PREFIX, page_size=1)

    def is_cancelled() -> bool:
        return any(r.url.path.endswith("/v2/_catalog") for r in registry.requests)

    with pytest.raises(CodeError) as error:
        await client.list_releases("sbx", is_cancelled=is_cancelled)

    assert code_of(error.value) == "store.transfer_cancelled"
    catalog_requests = [r for r in registry.requests if r.url.path.endswith("/v2/_catalog")]
    assert len(catalog_requests) == 1
    assert not [r for r in registry.requests if "/tags/list" in r.url.path]


async def test_list_releases_checks_cancellation_between_tag_pages() -> None:
    registry = FakeRegistry(prefix=PREFIX)
    first = make_image(labels=labels_for(image="demo", version="1.0.0"), layers=[b"first"])
    second = make_image(labels=labels_for(image="demo", version="1.1.0"), layers=[b"second"])
    registry.seed_image("demo", "1.0.0", first)
    registry.seed_image("demo", "1.1.0", second)
    client = make_client(registry, path_prefix=PREFIX, page_size=1)

    def is_cancelled() -> bool:
        return any("/tags/list" in r.url.path for r in registry.requests)

    with pytest.raises(CodeError) as error:
        await client.list_releases("sbx", is_cancelled=is_cancelled)

    assert code_of(error.value) == "store.transfer_cancelled"
    tag_requests = [r for r in registry.requests if "/tags/list" in r.url.path]
    assert len(tag_requests) == 1
    assert not [r for r in registry.requests if "/manifests/" in r.url.path]


async def test_get_manifest_digest_and_tag_exists(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    image = make_image(labels=labels_for(), layers=[b"layer"])
    registry.seed_image("demo", "1.0.0", image)
    client = make_client(registry, path_prefix=PREFIX)
    assert await client.get_manifest_digest("demo", "1.0.0") == image.manifest_digest
    assert await client.tag_exists("demo", "1.0.0") is True
    assert await client.get_manifest_digest("demo", "2.0.0") is None
    assert await client.tag_exists("demo", "2.0.0") is False
    head_requests = [r for r in registry.requests if r.method == "HEAD"]
    assert len(head_requests) == 4
    assert all(
        r.headers.get("Accept")
        == (
            "application/vnd.oci.image.manifest.v1+json, "
            "application/vnd.docker.distribution.manifest.v2+json"
        )
        for r in head_requests
    )

    registry.override = lambda request: httpx.Response(500, text="broken")
    client = make_client(registry, path_prefix=PREFIX)
    with pytest.raises(CodeError) as head_error:
        await client.tag_exists("demo", "1.0.0")
    assert code_of(head_error.value) == "store.transfer_failed"
    with pytest.raises(CodeError) as digest_error:
        await client.get_manifest_digest("demo", "1.0.0")
    assert code_of(digest_error.value) == "store.transfer_failed"


async def test_default_scheme_https_and_explicit_http(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX)
    client = make_client(registry, endpoint="127.0.0.1:5000", path_prefix=PREFIX)
    assert await client.tag_exists("demo", "1.0.0") is False
    assert registry.requests[0].url.scheme == "https"

    registry2 = FakeRegistry(prefix=PREFIX)
    client2 = make_client(registry2, endpoint="http://127.0.0.1:8083", path_prefix=PREFIX)
    assert await client2.tag_exists("demo", "1.0.0") is False
    assert registry2.requests[0].url.scheme == "http"


async def test_anonymous_bearer_token_request_without_credentials(tmp_path: Path) -> None:
    registry = FakeRegistry(prefix=PREFIX, bearer=True)
    image = make_image(labels=labels_for(), layers=[b"layer"])
    registry.seed_image("demo", "1.0.0", image)
    client = make_client(registry, path_prefix=PREFIX)
    releases = await client.list_releases("sbx")
    assert len(releases) == 1
    assert len(registry.token_requests) == 1
    assert "Authorization" not in registry.token_requests[0].headers
    assert registry.token_requests[0].url.params["service"] == "fake-registry"


async def test_constructor_validation_and_repr() -> None:
    with pytest.raises(ValueError):
        OciRegistryClient("")
    with pytest.raises(ValueError):
        OciRegistryClient("http://user:pass@127.0.0.1:8083")
    client = OciRegistryClient(
        "http://127.0.0.1:8083",
        username="deploy",
        password="secret-pass",
        path_prefix="/repository/sbx-templates/",
    )
    assert client._basic_auth is not None
    text = repr(client)
    assert "127.0.0.1:8083/repository/sbx-templates" in text
    assert "secret-pass" not in text
    raw = base64.b64encode(b"deploy:secret-pass").decode()
    assert raw not in text
    await client.aclose()
