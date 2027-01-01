"""Операции хранилищ: публикация и импорт выпуска, каталог (T-3.1.7, T-3.1.8, FR-DST-08)."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import httpx
import pytest

from sbx_studio.library.models import Image
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.registry import operations as operations_module
from sbx_studio.registry.files import FileStoreClient
from sbx_studio.registry.files_models import (
    FileStoreFetchResult,
    FileStoreHead,
    FileStorePublishResult,
    FileStoreRelease,
    StoreCheckStep,
)
from sbx_studio.registry.oci import (
    FetchResult,
    OciRegistryClient,
    PublishResult,
    ReleaseInfo,
    StepResult,
)
from sbx_studio.registry.oci import StepStatus as OciStepStatus
from sbx_studio.registry.oci_layout import OCI_MANIFEST_MEDIA_TYPE
from sbx_studio.registry.oci_passport import ReleasePassport, passport_to_labels
from sbx_studio.registry.operations import RegistryOperations
from sbx_studio.registry.publications import (
    Publication,
    PublicationStore,
    source_hash_for_image,
)
from sbx_studio.registry.release import manifest_json_for_passport
from sbx_studio.shared.models import DownloadProgress, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized
from unit.distribution.fakes import StubClient, add_image, make_engine, make_library, template
from unit.profiles.fakes import FakeCredentials

from .helpers import build_image_tar, make_image
from .support import capture


def _store_document(
    kind: str,
    *,
    anonymous: bool = True,
    ca: str | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    if kind == "oci":
        document: dict[str, Any] = {
            "schema": 1,
            "title": "Corp Nexus",
            "kind": "oci",
            "endpoint": "nexus.corp.local:8443",
            "namespace": "sbx",
            "auth": {"method": "anonymous"}
            if anonymous
            else {
                "method": "credentials",
                "username": "deploy",
            },
        }
        if ca is not None:
            document["ca"] = ca
    else:
        document = {
            "schema": 1,
            "title": "Backup files",
            "kind": "file",
            "endpoint": "https://files.example.test",
            "namespace": "team",
            "auth": {"method": "anonymous"}
            if anonymous
            else {
                "method": "credentials",
                "username": "deploy",
            },
            "file": {"type": "nexus-raw", "repository": "sbx-raw"},
        }
        if ca is not None:
            document["ca"] = ca
    document.update(overrides)
    return document


def _setup(
    tmp_path: Path,
    *,
    kind: str = "oci",
    anonymous: bool = True,
    ca: str | None = None,
    credentials: FakeCredentials | None = None,
    client_provider: Any = None,
    client_factory: Any = None,
    demo: bool = False,
    store_overrides: dict[str, Any] | None = None,
    catalog_timeout: float | None = None,
    publish: Any = None,
) -> tuple[RegistryOperations, Any, LibraryService, PublicationStore, Path]:
    tmp_path.mkdir(parents=True, exist_ok=True)
    library = make_library(tmp_path)
    engine = make_engine(tmp_path)
    bound = library.current()
    bound.write_document(
        "store",
        "corp",
        _store_document(kind, anonymous=anonymous, ca=ca, **(store_overrides or {})),
        None,
    )
    data_dir = tmp_path / "data"
    publications = PublicationStore(data_dir)
    operations = RegistryOperations(
        engine,
        library,
        object(),
        publications,
        credentials.as_store() if credentials is not None else None,
        client_provider=client_provider,
        scrubber=SecretScrubber(),
        demo=demo,
        data_dir=data_dir,
        store_client_factory=client_factory,
        catalog_timeout=catalog_timeout,
        publish=publish,
    )
    return operations, engine, library, publications, bound.root


def _passport(
    image: str = "dotnet10",
    version: str = "1.0.0",
    **overrides: Any,
) -> ReleasePassport:
    data: dict[str, Any] = {
        "schema": 1,
        "image": image,
        "version": version,
        "title": "Dotnet 10",
        "agent_kind": "shell",
        "server_port": 4096,
        "network_allow": [],
        "env": [],
        "certificates": [],
        "sbx_version": "v0.56.0",
        "library_schema": 1,
        "created_at": "2026-12-18T10:00:00.000Z",
    }
    data.update(overrides)
    return ReleasePassport.model_validate(data)


def _ok_oci_steps() -> list[StepResult]:
    return [
        StepResult(name="dns", status=OciStepStatus.OK, code="store.step.dns_ok"),
        StepResult(name="tls", status=OciStepStatus.OK, code="store.step.tls_ok"),
        StepResult(name="auth", status=OciStepStatus.OK, code="store.step.auth_ok"),
        StepResult(name="catalog", status=OciStepStatus.OK, code="store.step.catalog_ok"),
    ]


def _ok_file_steps(host: str = "files.example.test") -> list[StoreCheckStep]:
    return [
        StoreCheckStep(
            code="dns",
            status="ok",
            explanation=Localized(code="store.check.dns.ok", params={"host": host}),
        ),
        StoreCheckStep(code="tls", status="ok", explanation=Localized(code="store.check.tls.ok")),
        StoreCheckStep(
            code="auth", status="ok", explanation=Localized(code="store.check.auth.anonymous")
        ),
        StoreCheckStep(
            code="catalog", status="ok", explanation=Localized(code="store.check.catalog.ok")
        ),
    ]


class FakeOciStore:
    """Подделка OCI-клиента: запоминает вызовы и отдаёт заготовленные ответы."""

    def __init__(self) -> None:
        self.password: str | None = None
        self.ca_file: Path | None = None
        self.check_result: list[StepResult] = _ok_oci_steps()
        self.releases: list[ReleaseInfo] = []
        self.exists = False
        self.tag_calls: list[tuple[str, str]] = []
        self.publish_calls: list[dict[str, Any]] = []
        self.publish_error: BaseException | None = None
        self.publish_digest = "sha256:" + "a" * 64
        self.publish_size = 64
        self.publish_paused: asyncio.Event | None = None
        self.publish_release: asyncio.Event | None = None
        self.manifest_calls: list[tuple[str, str]] = []
        self.manifest_digest: str | None = None
        self.fetch_bytes: bytes = b""
        self.fetch_result: FetchResult | None = None
        self.fetch_error: BaseException | None = None
        self.fetch_calls: list[tuple[str, str, Path]] = []
        self.closed = False

    async def aclose(self) -> None:
        self.closed = True

    async def check_steps(self) -> list[StepResult]:
        return list(self.check_result)

    async def list_releases(
        self,
        *,
        is_cancelled: Any = None,
        on_progress: Any = None,
    ) -> list[ReleaseInfo]:
        del is_cancelled, on_progress
        return list(self.releases)

    async def tag_exists(self, image: str, version: str) -> bool:
        self.tag_calls.append((image, version))
        return self.exists

    async def publish(
        self,
        tar_path: Path | str,
        image: str,
        version: str,
        *,
        progress: Any = None,
        is_cancelled: Any = None,
        passport: ReleasePassport | None = None,
        **_kwargs: Any,
    ) -> PublishResult:
        del is_cancelled
        self.publish_calls.append(
            {
                "tar_path": Path(tar_path),
                "image": image,
                "version": version,
                "passport": passport,
            }
        )
        if self.publish_error is not None:
            raise self.publish_error
        if progress is not None:
            progress(0, self.publish_size)
        if self.publish_paused is not None and self.publish_release is not None:
            self.publish_paused.set()
            await self.publish_release.wait()
        if progress is not None:
            progress(self.publish_size, self.publish_size)
        return PublishResult(
            image=image,
            version=version,
            tag=version,
            repository=f"sbx/{image}",
            digest=self.publish_digest,
            size=self.publish_size,
            url=f"nexus.corp.local:8443/sbx/{image}:{version}",
            manifest_media_type=OCI_MANIFEST_MEDIA_TYPE,
            uploaded_blobs=1,
            skipped_blobs=0,
        )

    async def get_manifest_digest(self, image: str, version: str) -> str | None:
        self.manifest_calls.append((image, version))
        return self.manifest_digest if self.manifest_digest is not None else self.publish_digest

    async def fetch(
        self,
        image: str,
        version: str,
        dest_tar_path: Path | str,
        *,
        progress: Any = None,
        is_cancelled: Any = None,
        **_kwargs: Any,
    ) -> FetchResult:
        del is_cancelled
        destination = Path(dest_tar_path)
        self.fetch_calls.append((image, version, destination))
        if self.fetch_error is not None:
            raise self.fetch_error
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(self.fetch_bytes)
        if progress is not None and self.fetch_result is not None:
            progress(0, self.fetch_result.tar_size)
            progress(self.fetch_result.tar_size, self.fetch_result.tar_size)
        assert self.fetch_result is not None
        return self.fetch_result


class FakeFileStore:
    """Подделка файлового клиента: каталог, публикация, HEAD и скачивание."""

    def __init__(self) -> None:
        self.password: str | None = None
        self.ca_file: Path | None = None
        self.check_result: list[StoreCheckStep] = _ok_file_steps()
        self.releases: list[FileStoreRelease] = []
        self.exists = False
        self.complete = False
        self.head_calls: list[tuple[str, str]] = []
        self.head_result: FileStoreHead | None = None
        self.publish_calls: list[dict[str, Any]] = []
        self.publish_error: BaseException | None = None
        self.publish_url = "https://files.example.test/repository/sbx-raw/team/dotnet10-1.0.0.tar"
        self.publish_digest = "a" * 64
        self.publish_size = 10
        self.fetch_bytes: bytes = b""
        self.fetch_manifest: dict[str, Any] = {}
        self.fetch_sha256: str | None = None
        self.fetch_size: int | None = None
        self.fetch_error: BaseException | None = None
        self.fetch_calls: list[tuple[str, str, Path]] = []
        self.closed = False

    async def aclose(self) -> None:
        self.closed = True

    async def check_steps(self) -> list[StoreCheckStep]:
        return list(self.check_result)

    async def list_releases(self) -> list[FileStoreRelease]:
        return list(self.releases)

    async def release_complete(self, image: str, version: str) -> bool:
        del image, version
        return self.complete

    async def head(self, image: str, version: str) -> FileStoreHead:
        self.head_calls.append((image, version))
        if self.head_result is not None:
            return self.head_result
        return FileStoreHead(
            image=image,
            version=version,
            exists=self.exists,
            size=self.publish_size if self.exists else None,
            sha256=self.publish_digest if self.exists else None,
        )

    async def publish(
        self,
        image: str,
        version: str,
        tar_path: Path | str,
        manifest: dict[str, Any],
        *,
        progress: Any = None,
        is_cancelled: Any = None,
        overwrite: bool = False,
    ) -> FileStorePublishResult:
        del is_cancelled
        self.publish_calls.append(
            {
                "image": image,
                "version": version,
                "tar_path": Path(tar_path),
                "manifest": manifest,
                "overwrite": overwrite,
            }
        )
        if self.publish_error is not None:
            raise self.publish_error
        if progress is not None:
            progress(DownloadProgress(done=5, total=10, rate=2.0))
        return FileStorePublishResult(
            image=image,
            version=version,
            url=self.publish_url,
            size=self.publish_size,
            sha256=self.publish_digest,
            created_at=utcnow(),
        )

    async def fetch(
        self,
        image: str,
        version: str,
        dest_tar_path: Path | str,
        *,
        progress: Any = None,
        is_cancelled: Any = None,
    ) -> FileStoreFetchResult:
        del is_cancelled
        destination = Path(dest_tar_path)
        self.fetch_calls.append((image, version, destination))
        if self.fetch_error is not None:
            raise self.fetch_error
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(self.fetch_bytes)
        sha256 = self.fetch_sha256 or hashlib.sha256(self.fetch_bytes).hexdigest()
        size = self.fetch_size if self.fetch_size is not None else len(self.fetch_bytes)
        if progress is not None:
            progress(DownloadProgress(done=size, total=size, rate=1.0))
        return FileStoreFetchResult(
            image=image,
            version=version,
            size=size,
            sha256=sha256,
            manifest=self.fetch_manifest,
        )


class Factory:
    """Фабрика клиента для тестов: запоминает аргументы вызова."""

    def __init__(self, client: Any) -> None:
        self.client = client
        self.calls: list[tuple[Any, str | None, Path | None]] = []

    def __call__(self, store: Any, password: str | None, ca_file: Path | None) -> Any:
        self.calls.append((store, password, ca_file))
        return self.client


def _configure(_client: Any, **values: Any) -> Any:
    for key, value in values.items():
        setattr(_client, key, value)
    return _client


async def _wait(engine: Any, operation_id: str) -> Any:
    final = await engine.wait_terminal(operation_id)
    assert final.status in {
        OperationStatus.SUCCEEDED,
        OperationStatus.FAILED,
        OperationStatus.INTERRUPTED,
    }
    return final


def _caught(action: Any) -> CodeError:
    try:
        action()
    except CodeError as error:
        return error
    raise AssertionError("expected CodeError")


async def _caught_async(action: Any) -> CodeError:
    try:
        await action()
    except CodeError as error:
        return error
    raise AssertionError("expected CodeError")


# --- проверка соединения ------------------------------------------------------


async def test_check_oci_maps_steps_and_succeeds_with_requires_auth(tmp_path: Path) -> None:
    """401 без учётных данных — успешный шаг с признаком authRequired, операция успешна."""
    client = FakeOciStore()
    client.check_result = [
        StepResult(name="dns", status=OciStepStatus.OK, code="store.step.dns_ok"),
        StepResult(name="tls", status=OciStepStatus.OK, code="store.step.tls_plain_http"),
        StepResult(
            name="auth",
            status=OciStepStatus.REQUIRES_AUTH,
            code="store.step.auth_required",
            hint="store.hint.add_credentials",
        ),
        StepResult(name="catalog", status=OciStepStatus.SKIPPED, code="store.step.skipped"),
    ]
    factory = Factory(client)
    ops, engine, _library, _pubs, _root = _setup(tmp_path, client_factory=factory)

    operation = ops.submit_check("corp")

    assert operation.type == "store.check"
    assert operation.object == "corp"
    assert operation.queue_class == "store:corp"
    assert operation.title == Localized(code="op.store.check", params={"store": "Corp Nexus"})
    assert operation.params is None
    final = await _wait(engine, operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert final.error is None
    assert [step.id for step in final.steps] == ["dns", "tls", "auth", "catalog"]
    assert [step.title.code for step in final.steps] == [
        "step.store.check.dns",
        "step.store.check.tls",
        "step.store.check.auth",
        "step.store.check.catalog",
    ]
    assert [step.status for step in final.steps] == [
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
        StepStatus.SKIPPED,
    ]
    auth = final.steps[2]
    assert auth.detail == {
        "status": "requires_auth",
        "code": "store.step.auth_required",
        "hint": "store.hint.add_credentials",
        "authRequired": True,
    }
    assert final.steps[3].detail == {"status": "skipped", "code": "store.step.skipped"}
    assert client.closed is True
    assert len(factory.calls) == 1


async def test_check_oci_with_credentials_passes_auth_step(tmp_path: Path) -> None:
    """OCI с записанными логином и паролем: шаг авторизации проходит как «принята»."""
    client = FakeOciStore()
    client.check_result = _ok_oci_steps()
    credentials = FakeCredentials()
    credentials.data["registry:corp"] = "secret-pass"
    factory = Factory(client)
    ops, engine, _library, _pubs, _root = _setup(
        tmp_path,
        anonymous=False,
        credentials=credentials,
        client_factory=factory,
    )

    operation = ops.submit_check("corp")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert [step.status for step in final.steps] == [StepStatus.SUCCEEDED] * 4
    auth = final.steps[2]
    assert auth.detail == {"status": "ok", "code": "store.step.auth_ok"}
    assert factory.calls[0][1] == "secret-pass"
    assert factory.calls[0][0].auth.username == "deploy"


async def test_check_file_client_steps_params_and_titles(tmp_path: Path) -> None:
    client = FakeFileStore()
    ops, engine, _library, _pubs, _root = _setup(
        tmp_path, kind="file", client_factory=Factory(client)
    )

    operation = ops.submit_check("corp")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert [step.status for step in final.steps] == [StepStatus.SUCCEEDED] * 4
    assert final.steps[0].detail == {
        "status": "ok",
        "code": "store.check.dns.ok",
        "params": {"host": "files.example.test"},
    }
    assert final.steps[2].detail == {"status": "ok", "code": "store.check.auth.anonymous"}


async def test_check_credential_failure_fails_without_client(tmp_path: Path) -> None:
    credentials = FakeCredentials(available=False)
    factory = Factory(FakeOciStore())
    ops, engine, _library, _pubs, _root = _setup(
        tmp_path,
        anonymous=False,
        credentials=credentials,
        client_factory=factory,
    )

    operation = ops.submit_check("corp")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "store.credential_failed"
    assert final.error.params == {"reason": "os_store_unavailable"}
    assert final.error.hints == ["store.hint.credential_failed"]
    assert factory.calls == []


async def test_check_store_and_image_errors_on_submit(tmp_path: Path) -> None:
    ops, _engine, _library, _pubs, _root = _setup(tmp_path)

    missing = _caught(lambda: ops.submit_check("ghost"))
    assert missing.body.code == "store.not_found"
    assert missing.body.params == {"value": "ghost"}

    with pytest.raises(CodeError) as bad_name:
        ops.submit_check("bad name")
    assert bad_name.value.body.code == "store.name_invalid"


# --- каталог ------------------------------------------------------------------


async def test_catalog_oci_annotates_present_published_and_reference(tmp_path: Path) -> None:
    client = FakeOciStore()
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:local")]
    credentials = FakeCredentials()
    credit_marker = "store-catalog-secret-1234567890"
    credentials.data["registry:corp"] = credit_marker
    factory = Factory(client)
    ops, _engine, library, pubs, _root = _setup(
        tmp_path,
        anonymous=False,
        credentials=credentials,
        client_provider=lambda: sbx.as_api(),
        client_factory=factory,
        store_overrides={"pathPrefix": "/repository/sbx-templates"},
    )
    client.releases = [
        ReleaseInfo(
            image="opencode",
            version="0.1.0",
            title="OpenCode",
            tag="0.1.0",
            digest="sha256:" + "a" * 64,
            repository="sbx/opencode",
            size=123,
            created_at="2026-12-18T10:00:00.000Z",
            passport=_passport("opencode", "0.1.0", title="OpenCode", agent_kind="opencode"),
        ),
        ReleaseInfo(
            image="other",
            version="2.0.0",
            title="Other",
            tag="2.0.0",
            digest="sha256:" + "b" * 64,
            repository="sbx/other",
            size=456,
            created_at="2026-12-18T11:00:00.000Z",
            passport=_passport("other", "2.0.0", title="Other", agent_kind="shell"),
        ),
    ]
    image = cast(Image, library.current().read_document("image", "opencode").model)
    pubs.record(
        Publication(
            library=library.current().id,
            store="corp",
            image="opencode",
            version="0.1.0",
            title="OpenCode",
            reference="nexus.corp.local:8443/repository/sbx-templates/sbx/opencode:0.1.0",
            digest="sha256:" + "a" * 64,
            size=123,
            published_at=utcnow(),
            source_hash=source_hash_for_image(image),
        )
    )

    catalog = await ops.catalog("corp")

    assert catalog.store == "corp"
    assert catalog.checked_at is not None
    assert [(item.image, item.version) for item in catalog.items] == [
        ("opencode", "0.1.0"),
        ("other", "2.0.0"),
    ]
    first = catalog.items[0]
    assert first.title == "OpenCode"
    assert first.size == 123
    assert first.created_at == "2026-12-18T10:00:00.000Z"
    assert first.digest == "sha256:" + "a" * 64
    assert first.reference == ("nexus.corp.local:8443/repository/sbx-templates/sbx/opencode:0.1.0")
    assert first.present is True
    assert first.published is True
    second = catalog.items[1]
    assert second.present is False
    assert second.published is False
    assert factory.calls[0][1] == credit_marker
    assert client.closed is True
    assert ops._scrubber.contains_registered(credit_marker) is False


async def test_catalog_file_uses_reference_and_formats_created_at(tmp_path: Path) -> None:
    client = FakeFileStore()
    client.releases = [
        FileStoreRelease(
            image="demo",
            version="1.0.0",
            size=77,
            sha256="c" * 64,
            created_at=datetime(2026, 12, 18, 10, 0, tzinfo=UTC),
            title="Demo",
            reference="https://files.example.test/repository/sbx-raw/team/demo/1.0.0/demo-1.0.0.tar",
        )
    ]
    ops, _engine, _library, _pubs, _root = _setup(
        tmp_path, kind="file", client_factory=Factory(client)
    )

    catalog = await ops.catalog("corp")

    assert len(catalog.items) == 1
    item = catalog.items[0]
    assert item.reference == client.releases[0].reference
    assert item.created_at == "2026-12-18T10:00:00.000Z"
    assert item.digest == "c" * 64
    assert item.title == "Demo"
    assert item.present is False
    assert item.published is False


async def test_catalog_demo_and_errors(tmp_path: Path) -> None:
    demo_ops, _engine, _library, _pubs, _root = _setup(tmp_path / "demo", demo=True)
    with pytest.raises(CodeError) as demo:
        await demo_ops.catalog("corp")
    assert demo.value.body.code == "system.demo"
    assert _caught(lambda: demo_ops.submit_check("corp")).body.code == "system.demo"
    publish_demo = await _caught_async(lambda: demo_ops.submit_publish("corp", "opencode"))
    assert publish_demo.body.code == "system.demo"
    fetch_demo = await _caught_async(lambda: demo_ops.submit_fetch("corp", "dotnet10", "1.0.0"))
    assert fetch_demo.body.code == "system.demo"

    ops, _engine, _library, _pubs, _root = _setup(tmp_path / "plain")
    with pytest.raises(CodeError) as missing:
        await ops.catalog("ghost")
    assert missing.value.body.code == "store.not_found"


async def test_catalog_invalid_store_config_becomes_coded_error(tmp_path: Path) -> None:
    ops, _engine, _library, _pubs, root = _setup(tmp_path)
    bad_document = {
        "schema": 1,
        "title": "Bad registry",
        "kind": "oci",
        "endpoint": "http://user:pass@registry.example.test",
        "namespace": "sbx",
        "auth": {"method": "anonymous"},
    }
    (root / "stores" / "bad.yaml").write_text(json.dumps(bad_document), encoding="utf-8")

    error = await _caught_async(lambda: ops.catalog("bad"))

    assert error.body.code == "store.config_invalid"
    assert error.body.params == {"store": "bad", "reason": "ValueError"}
    assert "ValueError" in error.body.technical


async def test_catalog_times_out_with_coded_error(tmp_path: Path) -> None:
    async def slow(request: httpx.Request) -> httpx.Response:
        del request
        await asyncio.sleep(1.0)
        return httpx.Response(200, json={"repositories": []})

    http_client = httpx.AsyncClient(transport=httpx.MockTransport(slow))
    oci_client = OciRegistryClient(
        endpoint="nexus.corp.local:8443",
        namespace="sbx",
        client=http_client,
    )
    ops, _engine, _library, _pubs, _root = _setup(
        tmp_path,
        client_factory=lambda _store, _password, _ca: oci_client,
        catalog_timeout=0.05,
    )

    started = time.monotonic()
    error = await _caught_async(lambda: ops.catalog("corp"))
    elapsed = time.monotonic() - started

    assert error.body.code == "store.catalog_timeout"
    assert error.body.params == {"store": "corp", "timeout": 1}
    assert elapsed < 0.5
    await http_client.aclose()


async def test_catalog_passes_cancellation_and_closes_client(tmp_path: Path) -> None:
    cancelled = {"value": False}

    def is_cancelled() -> bool:
        return bool(cancelled["value"])

    class _CancelAfterFirst:
        def __init__(self) -> None:
            self.read: list[str] = []
            self.closed = False
            self.cancelled: Any = None

        async def aclose(self) -> None:
            self.closed = True

        async def list_releases(
            self,
            *,
            is_cancelled: Any = None,
            on_progress: Any = None,
        ) -> Any:
            del on_progress
            self.cancelled = is_cancelled
            for repo in ("sbx/first", "sbx/second"):
                if is_cancelled is not None and is_cancelled():
                    raise CodeError(
                        ErrorBody(code="store.transfer_cancelled", technical="cancelled")
                    )
                self.read.append(repo)
                if repo == "sbx/first":
                    cancelled["value"] = True
            return []

    client = _CancelAfterFirst()
    ops, _engine, _library, _pubs, _root = _setup(tmp_path, client_factory=Factory(client))

    error = await _caught_async(lambda: ops.catalog("corp", is_cancelled=is_cancelled))

    assert error.body.code == "store.transfer_cancelled"
    assert client.read == ["sbx/first"]
    assert client.cancelled is is_cancelled
    assert client.closed is True


async def test_catalog_publishes_progress_and_throttles_events(tmp_path: Path) -> None:
    events: list[tuple[str, dict[str, Any]]] = []

    class _ProgressClient:
        def __init__(self) -> None:
            self.closed = False
            self.progress: Any = None

        async def aclose(self) -> None:
            self.closed = True

        async def list_releases(
            self,
            *,
            is_cancelled: Any = None,
            on_progress: Any = None,
        ) -> Any:
            del is_cancelled
            self.progress = on_progress
            for index in range(1, 4):
                if on_progress is not None:
                    on_progress(index, 3)
            return []

    client = _ProgressClient()
    ops, _engine, _library, _pubs, _root = _setup(
        tmp_path,
        client_factory=Factory(client),
        publish=lambda topic, data: events.append((topic, dict(data))),
    )

    catalog = await ops.catalog("corp")

    assert catalog.store == "corp"
    assert client.progress is not None
    assert client.closed is True
    # Три вызова подряд за один миг: событие одно — не чаще 4 раз в секунду.
    assert events == [
        (
            operations_module.TOPIC_CATALOG_PROGRESS,
            {"store": "corp", "repositories": 1, "total": 3},
        )
    ]


# --- публикация ---------------------------------------------------------------


async def test_publish_oci_prepares_tar_passport_uploads_verifies_and_records(
    tmp_path: Path,
) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client = FakeOciStore()
    client.publish_digest = "sha256:" + "d" * 64
    client.publish_size = 42
    factory = Factory(client)
    ops, engine, library, pubs, root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=factory,
    )

    operation = await ops.submit_publish("corp", "opencode")

    assert operation.type == "store.publish"
    assert operation.object == "corp"
    assert operation.queue_class == "store:corp"
    assert operation.title == Localized(
        code="op.store.publish",
        params={"store": "Corp Nexus", "image": "opencode", "version": "0.1.0"},
    )
    assert operation.params is None
    final = await _wait(engine, operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert final.error is None
    assert [step.id for step in final.steps] == [
        "prepare",
        "passport",
        "upload",
        "verify",
        "record",
    ]
    assert [step.title.code for step in final.steps] == [
        "step.store.publish.prepare",
        "step.store.publish.passport",
        "step.store.publish.upload",
        "step.store.publish.verify",
        "step.store.publish.record",
    ]
    assert all(step.status is StepStatus.SUCCEEDED for step in final.steps)
    assert final.progress is not None
    assert final.progress.unit == "bytes"
    assert final.progress.done == 42
    assert final.progress.total == 42
    assert final.progress.rate is not None

    assert len(client.publish_calls) == 1
    published = client.publish_calls[0]
    assert published["image"] == "opencode"
    assert published["version"] == "0.1.0"
    local_tar = root / ".studio" / "dist" / "opencode-0.1.0.tar"
    assert local_tar.is_file()
    tar_bytes = local_tar.read_bytes()
    assert tar_bytes == b"tar-payload"
    local_sum = root / ".studio" / "dist" / "opencode-0.1.0.tar.sha256"
    assert local_sum.read_text(encoding="utf-8") == (
        f"{hashlib.sha256(tar_bytes).hexdigest()}  {local_tar.name}\n"
    )
    local_passport = root / ".studio" / "dist" / "opencode-0.1.0.txt"
    assert local_passport.is_file()
    assert json.loads(local_passport.read_text(encoding="utf-8"))["schema"] == 1
    assert not list((root / ".studio" / "dist").glob("*.tmp.*"))
    passport = cast(ReleasePassport, published["passport"])
    assert passport.schema == 2
    assert passport.image == "opencode"
    assert passport.version == "0.1.0"
    assert passport.title == "OpenCode"
    assert passport.agent_kind == "opencode"
    assert passport.size == len(tar_bytes)
    assert passport.sha256 == hashlib.sha256(tar_bytes).hexdigest()
    assert passport.sbx_version == "v0.56.0"
    assert client.tag_calls == [("opencode", "0.1.0"), ("opencode", "0.1.0")]
    assert client.manifest_calls == [("opencode", "0.1.0")]
    assert sbx.events == [
        "create_from_template",
        "stop_sandbox",
        "template_save",
        "remove_sandbox",
    ]
    assert not list((root / ".studio" / "dist").glob("*.tmp.tar"))

    records = pubs.list_records(library_id=library.current().id)
    assert len(records) == 1
    record = records[0]
    image = cast(Image, library.current().read_document("image", "opencode").model)
    assert record.store == "corp"
    assert record.image == "opencode"
    assert record.version == "0.1.0"
    assert record.title == "OpenCode"
    assert record.reference == "nexus.corp.local:8443/sbx/opencode:0.1.0"
    assert record.digest == client.publish_digest
    assert record.size == 42
    assert record.source_hash == source_hash_for_image(image)
    assert factory.calls[0][1] is None  # анонимное хранилище — без пароля


async def test_publish_file_store_uses_manifest_overwrite_and_verifies_head(
    tmp_path: Path,
) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client = FakeFileStore()
    digest = hashlib.sha256(b"tar-payload").hexdigest()
    client.publish_digest = digest
    client.publish_size = len(b"tar-payload")
    client.exists = True
    client.head_result = FileStoreHead(
        image="opencode", version="0.1.0", exists=True, size=len(b"tar-payload"), sha256=digest
    )
    ops, engine, library, pubs, _root = _setup(
        tmp_path,
        kind="file",
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )

    operation = await ops.submit_publish("corp", "opencode", replace=True, confirmed_tag="0.1.0")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert len(client.publish_calls) == 1
    call = client.publish_calls[0]
    assert call["overwrite"] is True
    manifest = call["manifest"]
    assert manifest["image"] == "opencode"
    assert manifest["version"] == "0.1.0"
    assert manifest["size"] == len(b"tar-payload")
    assert manifest["sha256"] == digest
    assert manifest == manifest_json_for_passport(ReleasePassport.model_validate(manifest))
    assert client.head_calls == [("opencode", "0.1.0")]
    records = pubs.list_records(library_id=library.current().id)
    assert len(records) == 1
    assert records[0].digest == digest
    assert records[0].reference == client.publish_url


async def test_publish_validations_and_client_errors(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client = FakeOciStore()
    ops, _engine, _library, _pubs, _root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )

    unconfirmed = await _caught_async(lambda: ops.submit_publish("corp", "opencode", replace=True))
    assert unconfirmed.body.code == "store.replace_unconfirmed"
    assert unconfirmed.body.params == {"image": "opencode", "version": "0.1.0"}
    assert unconfirmed.body.hints == ["store.hint.replace_unconfirmed"]

    client.exists = True
    exists = await _caught_async(lambda: ops.submit_publish("corp", "opencode"))
    assert exists.body.code == "store.tag_exists"
    assert exists.body.params == {"image": "opencode", "version": "0.1.0"}
    assert exists.body.hints == ["store.hint.tag_exists"]

    missing = await _caught_async(lambda: ops.submit_publish("ghost", "opencode"))
    assert missing.body.code == "store.not_found"
    image_missing = await _caught_async(lambda: ops.submit_publish("corp", "ghost"))
    assert image_missing.body.code == "render.image_not_found"
    bad_version = await _caught_async(
        lambda: ops.submit_publish("corp", "opencode", "not-a-version")
    )
    assert bad_version.body.code == "store.version_invalid"

    no_sbx_ops, _engine2, _library2, _pubs2, _root2 = _setup(tmp_path / "nosbx")
    no_sbx = await _caught_async(lambda: no_sbx_ops.submit_publish("corp", "opencode"))
    assert no_sbx.body.code == "system.no_sbx"


async def test_publish_template_missing_fails_prepare(tmp_path: Path) -> None:
    sbx = StubClient()
    client = FakeOciStore()
    factory = Factory(client)
    ops, engine, _library, _pubs, _root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=factory,
    )

    operation = await ops.submit_publish("corp", "opencode")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "template.not_found"
    assert final.error.params == {
        "reference": "docker.io/library/opencode:0.1.0",
        "name": "opencode",
    }
    assert final.error.hints == ["template.hint.build_first"]
    prepare = next(step for step in final.steps if step.id == "prepare")
    assert prepare.status is StepStatus.FAILED
    assert client.publish_calls == []
    assert sbx.create_calls == []


async def test_publish_cancel_during_create_cleans_sandbox_and_temp(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    sbx.wait_cancel = True
    client = FakeOciStore()
    ops, engine, _library, _pubs, root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )

    operation = await ops.submit_publish("corp", "opencode")
    await _wait_event(sbx.create_started)
    engine.cancel(operation.id)
    final = await engine.wait_terminal(operation.id, timeout=5.0)

    assert final.status is OperationStatus.INTERRUPTED
    assert final.error is not None and final.error.code == "op.cancelled"
    assert len(sbx.create_calls) == 1
    assert sbx.remove_calls == [sbx.create_calls[0][0]]
    assert client.publish_calls == []
    dist = root / ".studio" / "dist"
    assert not (dist / "opencode-0.1.0.tar").exists()
    assert not list(dist.glob("*.tmp.tar"))


async def test_publish_upload_error_and_verify_mismatch(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client = FakeOciStore()
    client.publish_error = CodeError(
        ErrorBody(code="store.transfer_failed", technical="upload failed")
    )
    ops, engine, library, pubs, root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )

    operation = await ops.submit_publish("corp", "opencode")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None and final.error.code == "store.transfer_failed"
    upload = next(step for step in final.steps if step.id == "upload")
    assert upload.status is StepStatus.FAILED
    assert pubs.list_records(library_id=library.current().id) == []
    assert not (root / ".studio" / "dist" / "opencode-0.1.0.tar").exists()
    assert not list((root / ".studio" / "dist").glob("*.tmp.tar"))

    client.publish_error = None
    client.manifest_digest = "sha256:" + "e" * 64
    manual_ops = RegistryOperations(
        engine,
        library,
        object(),
        pubs,
        None,
        client_provider=lambda: sbx.as_api(),
        scrubber=SecretScrubber(),
        data_dir=tmp_path,
        store_client_factory=Factory(client),
    )
    second = await manual_ops.submit_publish("corp", "opencode")
    second_final = await _wait(engine, second.id)
    assert second_final.status is OperationStatus.FAILED
    assert second_final.error is not None
    assert second_final.error.code == "store.digest_mismatch"
    assert second_final.error.params == {
        "expected": client.publish_digest,
        "actual": client.manifest_digest,
        "stage": "verify",
        "tagSent": True,
    }
    verify = next(step for step in second_final.steps if step.id == "verify")
    assert verify.status is StepStatus.FAILED
    published_tar = root / ".studio" / "dist" / "opencode-0.1.0.tar"
    assert published_tar.is_file()
    published_bytes = published_tar.read_bytes()
    assert hashlib.sha256(published_bytes).hexdigest() in (
        root / ".studio" / "dist" / "opencode-0.1.0.tar.sha256"
    ).read_text(encoding="utf-8")


# --- импорт -------------------------------------------------------------------


async def _wait_event(event: Any, timeout: float = 4.0) -> None:
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        if event.is_set():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("event was not set in time")


async def _wait_until(predicate: Any, timeout: float = 4.0) -> None:
    deadline = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < deadline:
        if predicate():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("condition was not met in time")


async def test_fetch_oci_verifies_and_creates_image(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.load_adds_template = template("docker.io/library/dotnet10", "1.0.0", "sha256:loaded")
    passport = _passport()
    labels = passport_to_labels(passport)
    image = make_image(labels=labels)
    source_tar = build_image_tar(tmp_path / "source.tar", image, name="dotnet10", version="1.0.0")
    tar_bytes = source_tar.read_bytes()
    content_size = (
        len(image.manifest_bytes) + len(image.config_bytes) + sum(len(x) for x in image.layers)
    )
    client = FakeOciStore()
    client.fetch_bytes = tar_bytes
    client.fetch_result = FetchResult(
        image="dotnet10",
        version="1.0.0",
        tag="1.0.0",
        repository="sbx/dotnet10",
        digest=image.manifest_digest,
        size=content_size,
        tar_size=len(tar_bytes),
        passport=passport,
        labels=labels,
    )
    ops, engine, library, pubs, _root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )

    operation = await ops.submit_fetch("corp", "dotnet10", "1.0.0")

    assert operation.type == "store.fetch"
    assert operation.object == "corp"
    assert operation.queue_class == "store:corp"
    assert operation.title == Localized(
        code="op.store.fetch",
        params={"store": "Corp Nexus", "image": "dotnet10", "version": "1.0.0"},
    )
    assert operation.params is None
    final = await _wait(engine, operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == ["download", "verify", "load", "image"]
    assert [step.title.code for step in final.steps] == [
        "step.store.fetch.download",
        "step.store.fetch.verify",
        "step.store.fetch.load",
        "step.store.fetch.image",
    ]
    assert all(step.status is StepStatus.SUCCEEDED for step in final.steps)
    assert final.steps[3].detail == {"image": "dotnet10", "created": True}
    assert len(sbx.template_load_calls) == 1
    assert sbx.template_load_calls[0].endswith("dotnet10-1.0.0.tar")
    assert not (tmp_path / "data" / "registry" / "tmp" / operation.id).exists()
    created = library.current().read_document("image", "dotnet10")
    model = cast(Image, created.model)
    assert model.title == "Dotnet 10"
    assert model.version == "1.0.0"
    assert model.agent.kind == "shell"
    assert pubs.list_records() == []


def _file_passport_and_manifest(
    image: str = "dotnet10",
    version: str = "1.0.0",
    content: bytes = b"imported-tar",
    **overrides: Any,
) -> tuple[ReleasePassport, dict[str, Any]]:
    digest = hashlib.sha256(content).hexdigest()
    passport = _passport(
        image=image, version=version, size=len(content), sha256=digest, **overrides
    )
    return passport, manifest_json_for_passport(passport)


async def test_fetch_file_checks_passport_and_keeps_existing_image(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.load_adds_template = template("docker.io/library/dotnet10", "1.0.0", "sha256:loaded")
    passport, manifest = _file_passport_and_manifest()
    content = b"imported-tar"
    client = FakeFileStore()
    client.fetch_bytes = content
    client.fetch_manifest = manifest
    client.fetch_sha256 = hashlib.sha256(content).hexdigest()
    client.fetch_size = len(content)
    ops, engine, library, _pubs, _root = _setup(
        tmp_path,
        kind="file",
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )
    bound = library.current()
    existing_doc = {
        "schema": 1,
        "title": "Existing image",
        "version": "1.0.0",
        "agent": {"kind": "shell"},
        "network": {"groups": []},
    }
    bound.write_document("image", "dotnet10", existing_doc, None)

    operation = await ops.submit_fetch("corp", "dotnet10", "1.0.0")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    image_step = next(step for step in final.steps if step.id == "image")
    assert image_step.detail == {"image": "dotnet10", "created": False}
    stored = cast(Image, bound.read_document("image", "dotnet10").model)
    assert stored.title == "Existing image"
    assert passport.image == "dotnet10"


async def test_fetch_rejects_missing_or_mismatched_passport(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.load_adds_template = template("docker.io/library/dotnet10", "1.0.0", "sha256:loaded")
    client = FakeFileStore()
    client.fetch_bytes = b"tar"
    client.fetch_manifest = {}
    ops, engine, _library, _pubs, _root = _setup(
        tmp_path,
        kind="file",
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )

    first = await ops.submit_fetch("corp", "dotnet10", "1.0.0")
    first_final = await _wait(engine, first.id)
    assert first_final.status is OperationStatus.FAILED
    assert first_final.error is not None
    assert first_final.error.code == "store.passport_invalid"
    verify_step = next(step for step in first_final.steps if step.id == "verify")
    assert verify_step.status is StepStatus.FAILED
    assert sbx.template_load_calls == []

    _unused, manifest = _file_passport_and_manifest()
    client.fetch_manifest = manifest
    client.fetch_sha256 = "f" * 64
    client.fetch_size = len(b"tar")
    ops2, engine2, _library2, _pubs2, _root2 = _setup(
        tmp_path / "second",
        kind="file",
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )
    second = await ops2.submit_fetch("corp", "dotnet10", "1.0.0")
    second_final = await _wait(engine2, second.id)
    assert second_final.status is OperationStatus.FAILED
    assert second_final.error is not None
    assert second_final.error.code == "store.digest_mismatch"


async def test_fetch_already_present_and_validation_errors(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/dotnet10", "1.0.0", "sha256:aaa")]
    ops, _engine, _library, _pubs, _root = _setup(
        tmp_path, client_provider=lambda: sbx.as_api(), client_factory=Factory(FakeOciStore())
    )

    present = await _caught_async(lambda: ops.submit_fetch("corp", "dotnet10", "1.0.0"))
    assert present.body.code == "store.already_present"
    assert present.body.params == {"image": "dotnet10", "version": "1.0.0"}
    missing = await _caught_async(lambda: ops.submit_fetch("ghost", "dotnet10", "1.0.0"))
    assert missing.body.code == "store.not_found"
    bad_image = await _caught_async(lambda: ops.submit_fetch("corp", "bad name", "1.0.0"))
    assert bad_image.body.code == "image.name_invalid"
    assert bad_image.body.params == {"name": "bad name"}
    bad_version = await _caught_async(lambda: ops.submit_fetch("corp", "dotnet10", "nope"))
    assert bad_version.body.code == "store.version_invalid"

    no_sbx_ops, _engine2, _library2, _pubs2, _root2 = _setup(tmp_path / "nosbx")
    no_sbx = await _caught_async(lambda: no_sbx_ops.submit_fetch("corp", "dotnet10", "1.0.0"))
    assert no_sbx.body.code == "system.no_sbx"


async def test_fetch_template_load_failed_cleans_temp_and_fails(tmp_path: Path) -> None:
    from sbx_studio.sbx.parsers import SbxError

    sbx = StubClient()
    sbx.template_load_error = SbxError(
        "sbx.command_failed", {"args": ["template", "load"]}, "load failed"
    )
    passport, manifest = _file_passport_and_manifest()
    content = b"imported-tar"
    client = FakeFileStore()
    client.fetch_bytes = content
    client.fetch_manifest = manifest
    client.fetch_sha256 = hashlib.sha256(content).hexdigest()
    client.fetch_size = len(content)
    ops, engine, _library, _pubs, _root = _setup(
        tmp_path,
        kind="file",
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )

    operation = await ops.submit_fetch("corp", "dotnet10", "1.0.0")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "store.template_load_failed"
    assert final.error.params == {"image": "dotnet10", "version": "1.0.0", "exitCode": None}
    load = next(step for step in final.steps if step.id == "load")
    assert load.status is StepStatus.FAILED
    assert not (tmp_path / "data" / "registry" / "tmp" / operation.id).exists()
    assert passport.image == "dotnet10"


async def test_fetch_template_load_failed_keeps_cli_output_exit_code_and_hints(
    tmp_path: Path,
) -> None:
    from sbx_studio.sbx.parsers import SbxError

    raw = "error: request failed: 401 Unauthorized"
    sbx = StubClient()
    sbx.template_load_error = SbxError(
        "sbx.command_failed",
        {"args": ["template", "load"], "exitCode": 2},
        "template load: sbx exited with code 2",
        raw=raw,
        exit_code=2,
    )
    _, manifest = _file_passport_and_manifest()
    content = b"imported-tar"
    client = FakeFileStore()
    client.fetch_bytes = content
    client.fetch_manifest = manifest
    client.fetch_sha256 = hashlib.sha256(content).hexdigest()
    client.fetch_size = len(content)
    ops, engine, _library, _pubs, _root = _setup(
        tmp_path,
        kind="file",
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )

    operation = await ops.submit_fetch("corp", "dotnet10", "1.0.0")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.FAILED
    error = final.error
    assert error is not None
    assert error.code == "store.template_load_failed"
    assert error.params == {"image": "dotnet10", "version": "1.0.0", "exitCode": 2}
    assert error.output == raw
    assert error.hints == ["cli.registry_unauthorized_401.action"]
    assert [detail.code for detail in error.details] == ["cli.registry_unauthorized_401.cause"]


# --- публикации и предпросмотр ------------------------------------------------


async def test_publications_views_mark_stale_and_deleted_store(tmp_path: Path) -> None:
    ops, _engine, library, pubs, _root = _setup(tmp_path)
    add_image(library, "demo", "1.0.0")
    bound = library.current()
    image = cast(Image, bound.read_document("image", "opencode").model)
    demo_image = cast(Image, bound.read_document("image", "demo").model)
    records = [
        Publication(
            library=bound.id,
            store="corp",
            image="opencode",
            version="0.1.0",
            title="OpenCode",
            reference="nexus.corp.local:8443/sbx/opencode:0.1.0",
            digest="sha256:" + "a" * 64,
            size=100,
            published_at=datetime(2026, 12, 18, 10, 0, tzinfo=UTC),
            source_hash=source_hash_for_image(image),
        ),
        Publication(
            library=bound.id,
            store="corp",
            image="demo",
            version="1.0.0",
            title="Demo",
            reference="nexus.corp.local:8443/sbx/demo:1.0.0",
            digest="sha256:" + "b" * 64,
            size=200,
            published_at=datetime(2026, 12, 18, 11, 0, tzinfo=UTC),
            source_hash="0" * 64,
        ),
        Publication(
            library=bound.id,
            store="gone",
            image="ghost-image",
            version="1.0.0",
            title="Ghost",
            reference="files.example.test/team/ghost-image/1.0.0/ghost-image-1.0.0.tar",
            digest=None,
            size=None,
            published_at=datetime(2026, 12, 18, 12, 0, tzinfo=UTC),
            source_hash="1" * 64,
        ),
    ]
    for record in records:
        pubs.record(record)
    assert demo_image.title == "Image demo"

    views = await ops.publications()

    assert [view.image for view in views] == ["ghost-image", "demo", "opencode"]
    ghost, demo, opencode = views
    assert ghost.stale is True
    assert ghost.store_title is None
    assert demo.stale is True
    assert demo.store_title == "Corp Nexus"
    assert opencode.stale is False
    assert opencode.store_title == "Corp Nexus"
    assert opencode.reference == "nexus.corp.local:8443/sbx/opencode:0.1.0"
    assert opencode.digest == "sha256:" + "a" * 64
    assert opencode.size == 100
    assert opencode.published_at == datetime(2026, 12, 18, 10, 0, tzinfo=UTC)
    assert opencode.title == "OpenCode"

    filtered = await ops.publications(image="opencode")
    assert [view.image for view in filtered] == ["opencode"]
    by_store = await ops.publications(store="gone")
    assert [view.image for view in by_store] == ["ghost-image"]


async def test_publications_image_changed_after_record_is_stale(tmp_path: Path) -> None:
    ops, _engine, library, pubs, _root = _setup(tmp_path)
    bound = library.current()
    image = cast(Image, bound.read_document("image", "opencode").model)
    pubs.record(
        Publication(
            library=bound.id,
            store="corp",
            image="opencode",
            version="0.1.0",
            title="OpenCode",
            reference="nexus.corp.local:8443/sbx/opencode:0.1.0",
            digest="sha256:" + "a" * 64,
            size=100,
            published_at=utcnow(),
            source_hash=source_hash_for_image(image),
        )
    )
    assert (await ops.publications())[0].stale is False
    changed = image.model_copy(update={"title": "OpenCode changed"})
    doc = changed.model_dump(mode="json", by_alias=True)
    bound.write_document("image", "opencode", doc, bound.read_document("image", "opencode").hash)
    assert (await ops.publications())[0].stale is True


async def test_publish_preview_builds_passport_without_tar_and_reports_anonymous(
    tmp_path: Path,
) -> None:
    ops, _engine, _library, _pubs, _root = _setup(tmp_path, anonymous=True)

    preview = await ops.publish_preview("corp", "opencode")

    assert preview.store == "corp"
    assert preview.store_title == "Corp Nexus"
    assert preview.image == "opencode"
    assert preview.version == "0.1.0"
    assert preview.title == "OpenCode"
    assert preview.anonymous is True
    assert preview.passport.image == "opencode"
    assert preview.passport.version == "0.1.0"
    assert preview.passport.title == "OpenCode"
    assert preview.passport.size is None
    assert preview.passport.sha256 is None
    assert preview.passport.network_allow

    with_creds, _engine2, _library2, _pubs2, _root2 = _setup(tmp_path / "creds", anonymous=False)
    creds_preview = await with_creds.publish_preview("corp", "opencode", "2.0.0")
    assert creds_preview.anonymous is False
    assert creds_preview.version == "2.0.0"
    assert creds_preview.passport.version == "2.0.0"

    missing_store = await _caught_async(lambda: ops.publish_preview("ghost", "opencode"))
    assert missing_store.body.code == "store.not_found"
    missing_image = await _caught_async(lambda: ops.publish_preview("corp", "ghost"))
    assert missing_image.body.code == "render.image_not_found"
    bad_version = await _caught_async(lambda: ops.publish_preview("corp", "opencode", "bad"))
    assert bad_version.body.code == "store.version_invalid"


async def test_store_ca_file_passed_to_client_and_missing_ca_is_coded(tmp_path: Path) -> None:
    client = FakeFileStore()
    factory = Factory(client)
    ops, _engine, library, _pubs, _root = _setup(
        tmp_path,
        kind="file",
        ca="corp-ca",
        client_factory=factory,
    )
    library.current().write_certificate(
        "corp-ca",
        b"-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
    )

    catalog = await ops.catalog("corp")

    assert catalog.store == "corp"
    assert factory.calls[0][2] == library.current().certificate_path("corp-ca")

    library.current().delete_certificate("corp-ca")
    error = await _caught_async(lambda: ops.catalog("corp"))
    assert error.body.code == "store.ca_missing"
    assert error.body.params == {"name": "corp-ca"}
    assert error.body.hints == ["store.hint.check_ca"]


async def test_publish_upload_failure_keeps_previous_local_files(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client = FakeOciStore()
    client.publish_error = CodeError(
        ErrorBody(code="store.transfer_failed", technical="upload failed")
    )
    ops, engine, _library, _pubs, root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )
    dist = root / ".studio" / "dist"
    dist.mkdir(parents=True)
    old_tar = dist / "opencode-0.1.0.tar"
    old_sum = dist / "opencode-0.1.0.tar.sha256"
    old_passport = dist / "opencode-0.1.0.txt"
    old_tar.write_bytes(b"old-tar")
    old_sum.write_text("old-checksum\n", encoding="utf-8")
    old_passport.write_text("old-passport", encoding="utf-8")

    operation = await ops.submit_publish("corp", "opencode")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.FAILED
    assert old_tar.read_bytes() == b"old-tar"
    assert old_sum.read_text(encoding="utf-8") == "old-checksum\n"
    assert old_passport.read_text(encoding="utf-8") == "old-passport"
    assert not list(dist.glob("*.tmp.*"))


async def test_publish_verify_failure_keeps_published_tar_and_reports_stage(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client = FakeOciStore()
    client.publish_digest = "sha256:" + "d" * 64
    client.publish_size = 42
    client.manifest_digest = "sha256:" + "e" * 64
    ops, engine, _library, pubs, root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )

    operation = await ops.submit_publish("corp", "opencode")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "store.digest_mismatch"
    assert final.error.params["stage"] == "verify"
    assert final.error.params["tagSent"] is True
    assert pubs.list_records() == []
    dist = root / ".studio" / "dist"
    tar_path = dist / "opencode-0.1.0.tar"
    assert tar_path.read_bytes() == b"tar-payload"
    digest = hashlib.sha256(b"tar-payload").hexdigest()
    assert (dist / "opencode-0.1.0.tar.sha256").read_text(encoding="utf-8") == (
        f"{digest}  {tar_path.name}\n"
    )
    passport = json.loads((dist / "opencode-0.1.0.txt").read_text(encoding="utf-8"))
    assert passport["sha256"] == digest
    assert passport["size"] == len(b"tar-payload")
    assert passport["tar"] == tar_path.name
    assert "was sent to store" in engine.logs.read_text(operation.id)
    assert not list(dist.glob("*.tmp.*"))


async def test_publish_record_failure_keeps_files_and_repeat_with_replace(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client = FakeOciStore()
    client.publish_digest = "sha256:" + "d" * 64
    client.publish_size = 42
    ops, engine, library, pubs, root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )
    original_record = pubs.record
    attempts = {"count": 0}

    def failing_record(publication: Publication) -> None:
        attempts["count"] += 1
        if attempts["count"] == 1:
            raise OSError("disk full")
        original_record(publication)

    monkeypatch.setattr(pubs, "record", failing_record)

    operation = await ops.submit_publish("corp", "opencode")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "store.record_failed"
    assert final.error.params == {
        "image": "opencode",
        "version": "0.1.0",
        "store": "corp",
        "tagSent": True,
    }
    assert final.error.hints == ["store.hint.record_failed"]
    assert "recording the publication failed" in engine.logs.read_text(operation.id)
    dist = root / ".studio" / "dist"
    tar_path = dist / "opencode-0.1.0.tar"
    assert tar_path.read_bytes() == b"tar-payload"
    digest = hashlib.sha256(b"tar-payload").hexdigest()
    assert (dist / "opencode-0.1.0.tar.sha256").read_text(encoding="utf-8") == (
        f"{digest}  {tar_path.name}\n"
    )
    assert pubs.list_records() == []

    retry = await ops.submit_publish("corp", "opencode", replace=True, confirmed_tag="0.1.0")
    retry_final = await _wait(engine, retry.id)

    assert retry_final.status is OperationStatus.SUCCEEDED
    records = pubs.list_records(library_id=library.current().id)
    assert len(records) == 1
    assert records[0].digest == client.publish_digest


@pytest.mark.parametrize(
    ("stage", "target_suffix"),
    [
        ("tar", ".tar"),
        ("checksum", ".tar.sha256"),
        ("passport", ".txt"),
    ],
)
async def test_publish_replace_failure_restores_previous_release(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    stage: str,
    target_suffix: str,
) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client = FakeOciStore()
    client.publish_digest = "sha256:" + "d" * 64
    client.publish_size = 42
    ops, engine, _library, _pubs, root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )
    dist = root / ".studio" / "dist"
    dist.mkdir(parents=True, exist_ok=True)
    tar_path = dist / "opencode-0.1.0.tar"
    checksum_path = dist / "opencode-0.1.0.tar.sha256"
    passport_path = dist / "opencode-0.1.0.txt"
    tar_path.write_bytes(b"old-tar")
    checksum_path.write_text("old-checksum\n", encoding="utf-8")
    passport_path.write_text('{"old": true}', encoding="utf-8")
    original_replace = os.replace
    locked = dist / f"opencode-0.1.0{target_suffix}"

    def failing_replace(source: str | os.PathLike[str], target: str | os.PathLike[str]) -> None:
        if Path(target) == locked and ".tmp" in Path(source).name:
            raise OSError("target is locked")
        original_replace(source, target)

    monkeypatch.setattr(os, "replace", failing_replace)

    operation = await ops.submit_publish("corp", "opencode")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "store.transfer_failed"
    assert final.error.params == {
        "operation": "publish",
        "stage": stage,
        "tagSent": True,
    }
    assert tar_path.read_bytes() == b"old-tar"
    assert checksum_path.read_text(encoding="utf-8") == "old-checksum\n"
    assert passport_path.read_text(encoding="utf-8") == '{"old": true}'
    assert sorted(path.name for path in dist.iterdir()) == sorted(
        [tar_path.name, checksum_path.name, passport_path.name]
    )


async def test_publish_manifest_sent_failure_commits_local_files(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client = FakeOciStore()
    client.publish_error = CodeError(
        ErrorBody(
            code="store.digest_mismatch",
            params={
                "expected": "sha256:" + "d" * 64,
                "actual": "sha256:" + "e" * 64,
                "manifestSent": True,
            },
            technical="manifest digest mismatch after upload",
        )
    )
    ops, engine, _library, _pubs, root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )

    operation = await ops.submit_publish("corp", "opencode")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "store.digest_mismatch"
    assert final.error.params["stage"] == "verify"
    assert final.error.params["tagSent"] is True
    dist = root / ".studio" / "dist"
    tar_path = dist / "opencode-0.1.0.tar"
    assert tar_path.read_bytes() == b"tar-payload"
    digest = hashlib.sha256(b"tar-payload").hexdigest()
    assert digest in (dist / "opencode-0.1.0.tar.sha256").read_text(encoding="utf-8")
    assert "was sent to store" in engine.logs.read_text(operation.id)


_FILE_BASE = "https://files.example.test/repository/sbx-raw/team"
_FILE_TAR_URL = f"{_FILE_BASE}/opencode/0.1.0/opencode-0.1.0.tar"
_FILE_MANIFEST_URL = f"{_FILE_BASE}/opencode/0.1.0/manifest.json"
_FILE_CHECKSUM_URL = f"{_FILE_BASE}/opencode/0.1.0/opencode-0.1.0.tar.sha256"
_FILE_INDEX_URL = f"{_FILE_BASE}/index.json"


def _objects_http(objects: dict[str, bytes]) -> httpx.AsyncClient:
    async def handler(request: httpx.Request) -> httpx.Response:
        item = await capture(request)
        data = objects.get(item.url)
        if request.method == "PUT":
            objects[item.url] = item.body
            return httpx.Response(201)
        if request.method == "HEAD":
            if data is None:
                return httpx.Response(404)
            return httpx.Response(200, headers={"Content-Length": str(len(data))})
        if request.method == "GET":
            if data is None:
                return httpx.Response(404)
            return httpx.Response(200, content=data, headers={"Content-Length": str(len(data))})
        return httpx.Response(405)

    return httpx.AsyncClient(
        transport=httpx.MockTransport(cast(Any, handler)), follow_redirects=True
    )


def _object_client_factory(http: httpx.AsyncClient) -> Any:
    def make(store: Any, password: str | None, ca_file: Path | None) -> FileStoreClient:
        del password, ca_file
        return FileStoreClient(store, client=http)

    return make


async def test_publish_file_partial_files_without_index_completes_repeat(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    objects: dict[str, bytes] = {
        _FILE_TAR_URL: b"old-partial-tar",
        _FILE_MANIFEST_URL: b"{}",
        _FILE_CHECKSUM_URL: b"old-checksum\n",
    }
    http = _objects_http(objects)
    try:
        ops, engine, _library, _pubs, _root = _setup(
            tmp_path,
            kind="file",
            client_provider=lambda: sbx.as_api(),
            client_factory=_object_client_factory(http),
        )

        operation = await ops.submit_publish("corp", "opencode")
        final = await _wait(engine, operation.id)

        assert final.status is OperationStatus.SUCCEEDED
        assert objects[_FILE_TAR_URL] == b"tar-payload"
        digest = hashlib.sha256(b"tar-payload").hexdigest()
        index_doc = json.loads(objects[_FILE_INDEX_URL].decode("utf-8"))
        assert len(index_doc["releases"]) == 1
        entry = index_doc["releases"][0]
        assert entry["image"] == "opencode"
        assert entry["version"] == "0.1.0"
        assert entry["size"] == len(b"tar-payload")
        assert entry["sha256"] == digest
        assert entry["title"] == "OpenCode"
        assert entry["createdAt"]

        full = await _caught_async(lambda: ops.submit_publish("corp", "opencode"))
        assert full.body.code == "store.tag_exists"
        assert full.body.params == {"image": "opencode", "version": "0.1.0"}
    finally:
        await http.aclose()


async def test_publish_file_index_entry_without_files_is_restored(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    digest = hashlib.sha256(b"missing-tar").hexdigest()
    index_doc = {
        "schema": 1,
        "releases": [
            {
                "image": "opencode",
                "version": "0.1.0",
                "size": len(b"missing-tar"),
                "sha256": digest,
                "createdAt": "2026-12-18T10:00:00.000Z",
                "title": "OpenCode",
            }
        ],
    }
    objects: dict[str, bytes] = {
        _FILE_INDEX_URL: json.dumps(index_doc).encode("utf-8"),
    }
    http = _objects_http(objects)
    try:
        ops, engine, _library, _pubs, _root = _setup(
            tmp_path,
            kind="file",
            client_provider=lambda: sbx.as_api(),
            client_factory=_object_client_factory(http),
        )

        operation = await ops.submit_publish("corp", "opencode")
        final = await _wait(engine, operation.id)

        assert final.status is OperationStatus.SUCCEEDED
        assert objects[_FILE_TAR_URL] == b"tar-payload"
        assert objects[_FILE_MANIFEST_URL]
        assert (
            objects[_FILE_CHECKSUM_URL]
            .decode("utf-8")
            .startswith(hashlib.sha256(b"tar-payload").hexdigest())
        )
        restored = json.loads(objects[_FILE_INDEX_URL].decode("utf-8"))
        assert len(restored["releases"]) == 1
        assert restored["releases"][0]["sha256"] == hashlib.sha256(b"tar-payload").hexdigest()
    finally:
        await http.aclose()


async def test_publish_prepare_reports_byte_progress(tmp_path: Path) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    payload = b"tar-payload"
    sbx.template_save_content = payload
    client = FakeOciStore()
    client.publish_size = 42
    ops, engine, _library, _pubs, _root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )

    operation = await ops.submit_publish("corp", "opencode")
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    progress_events: list[dict[str, Any]] = []
    for envelope in engine.bus.events_for_op(operation.id):
        if envelope.kind != "op.updated":
            continue
        current = envelope.data.get("operation")
        if not isinstance(current, dict):
            continue
        progress = current.get("progress")
        if isinstance(progress, dict):
            progress_events.append(cast(dict[str, Any], progress))
    prepare_progress = [
        item
        for item in progress_events
        if item.get("unit") == "bytes" and item.get("total") == len(payload)
    ]
    assert prepare_progress
    assert prepare_progress[-1]["done"] == len(payload)


async def test_publish_upload_reports_stalled_and_resume(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(operations_module, "PUBLISH_STALL_SECONDS", 0.05)
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client = FakeOciStore()
    client.publish_size = 42
    client.publish_paused = asyncio.Event()
    client.publish_release = asyncio.Event()
    ops, engine, _library, _pubs, _root = _setup(
        tmp_path,
        client_provider=lambda: sbx.as_api(),
        client_factory=Factory(client),
    )

    operation = await ops.submit_publish("corp", "opencode")
    await _wait_event(client.publish_paused)

    def upload_step() -> Any:
        current = engine.get(operation.id)
        assert current is not None
        return next(step for step in current.steps if step.id == "upload")

    await _wait_until(lambda: upload_step().detail.get("stalled") is True)
    assert upload_step().detail == {"stalled": True}
    state = engine.get(operation.id)
    assert state is not None and state.progress is not None
    assert state.progress.rate == 0.0

    client.publish_release.set()
    await _wait_until(lambda: not upload_step().detail.get("stalled"))
    final = await _wait(engine, operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    log = engine.logs.read_text(operation.id)
    assert "stalled: no data for" in log
    assert "resumed" in log


__all__ = ["Factory", "FakeFileStore", "FakeOciStore"]
