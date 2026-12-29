"""Контракт маршрутов хранилищ образов: CRUD, статусы, заголовок состояния и сеанс (T-3.1.1).

Приложение собрано настоящим корнем композиции (`compose`): служба хранилищ
работает от библиотеки; клиент `sbx` — подделка на записях репозитория и для
маршрутов хранилищ не вызывается.
"""

from __future__ import annotations

import asyncio
import hashlib
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import APIRouter
from fastapi.testclient import TestClient
from unit.distribution.fakes import StubClient, template
from unit.profiles.fakes import FakeCredentials

import sbx_studio.registry.operations as operations_module
from sbx_studio.api.app import create_app
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.composition import compose
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.app.stores_part import build_stores_part
from sbx_studio.library.models import Image
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.platform.credentials import registry_password_key
from sbx_studio.registry.files_models import FileStoreFetchResult, FileStoreHead
from sbx_studio.registry.oci import PublishResult, ReleaseInfo, StepResult
from sbx_studio.registry.oci import StepStatus as OciStepStatus
from sbx_studio.registry.oci_layout import OCI_MANIFEST_MEDIA_TYPE
from sbx_studio.registry.oci_passport import ReleasePassport
from sbx_studio.registry.publications import Publication, PublicationStore, source_hash_for_image
from sbx_studio.registry.release import manifest_json_for_passport
from sbx_studio.sbx.commands.secrets import RegistrySecretSpec
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"
BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
MARKER = "registry-secret-MARKER-contract-1234567890"
HOST = "nexus.corp.local:8443"


class _SecretFakeSbx(FakeSbx):
    """Подделка sbx, принимающая команды ключей реестра (их нет в записях)."""

    def __init__(self, records: RecordStore) -> None:
        super().__init__(records)
        self.registry_sets: list[tuple[RegistrySecretSpec, str]] = []
        self.registry_removed: list[str] = []

    def set_registry_secret(
        self, spec: RegistrySecretSpec, value: str, *, on_output: Any = None
    ) -> None:
        del on_output
        self.registry_sets.append((spec, value))

    def remove_registry_secret(self, registry: str, *, on_output: Any = None) -> None:
        del on_output
        self.registry_removed.append(registry)


class Harness:
    """Приложение с корнем композиции и библиотекой со стартовым набором."""

    def __init__(self, tmp_path: Path, *, sbx: Any = None, demo: bool = False) -> None:
        self.data_dir = tmp_path / "data"
        self.credentials = FakeCredentials()
        self.sbx = sbx if sbx is not None else _SecretFakeSbx(RecordStore(FIXTURES))
        scrubber = SecretScrubber()
        settings = SettingsStore(self.data_dir / "settings.json")
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=self.data_dir, demo=demo),
            settings=settings,
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=self.data_dir / "webui",
        )
        self.library = LibraryService(settings)
        self.library.create_library(tmp_path / "lib", "Тест")
        self.root = self.library.current().root
        self.composition = compose(
            self.state,
            sbx_api=self.sbx,
            network_ports=False,
            credentials=self.credentials.as_store(),
        )
        self._client = TestClient(
            create_app(self.state, extra_routers=self.composition.routers),
            base_url=f"http://127.0.0.1:{PORT}",
        )
        self.http: TestClient = self._client

    def __enter__(self) -> Harness:
        self.http = self._client.__enter__()
        ticket = self.http.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()[
            "ticket"
        ]
        exchanged = self.http.post(
            f"{PREFIX}/auth/session",
            json={"ticket": ticket},
            headers=STATE_HEADER_ONLY,
        )
        assert exchanged.status_code == 204
        return self

    def __exit__(self, *exc: object) -> None:
        self._client.__exit__(*exc)


@pytest.fixture()
def harness(tmp_path: Path) -> Iterator[Harness]:
    env = Harness(tmp_path)
    with env:
        yield env


def _oci_document(**overrides: Any) -> dict[str, Any]:
    document: dict[str, Any] = {
        "schema": 1,
        "title": "Corp Nexus",
        "kind": "oci",
        "endpoint": "nexus.corp.local:8443",
        "namespace": "sbx",
        "auth": {"method": "credentials", "username": "sbx-deploy"},
    }
    document.update(overrides)
    return document


def _file_document(**overrides: Any) -> dict[str, Any]:
    document: dict[str, Any] = {
        "schema": 1,
        "title": "Резервные тары",
        "kind": "file",
        "endpoint": "https://nexus.corp.local",
        "namespace": "sbx-images",
        "pathPrefix": "/repository/sbx-templates",
        "auth": {"method": "anonymous"},
        "file": {"type": "nexus-raw", "repository": "templates"},
    }
    document.update(overrides)
    return document


def test_stores_crud_and_errors(harness: Harness) -> None:
    h = harness
    empty = h.http.get(f"{PREFIX}/stores")
    assert empty.status_code == 200
    assert empty.json() == []

    no_header = h.http.put(f"{PREFIX}/stores/corp", json={"document": _oci_document()})
    assert no_header.status_code == 403
    assert no_header.json()["error"]["code"] == "auth.state_header_required"

    created = h.http.put(
        f"{PREFIX}/stores/corp",
        json={"document": _oci_document()},
        headers=STATE_HEADER_ONLY,
    )
    assert created.status_code == 200
    envelope = created.json()
    document = envelope["document"]
    assert document["schema"] == 1
    assert document["title"] == "Corp Nexus"
    assert document["kind"] == "oci"
    assert document["endpoint"] == "nexus.corp.local:8443"
    assert document["namespace"] == "sbx"
    assert document["pathPrefix"] is None
    assert document["auth"] == {"method": "credentials", "username": "sbx-deploy"}
    assert document["ca"] is None
    assert document["file"] is None
    assert envelope["hash"]
    assert envelope["modifiedAt"].endswith("Z")
    assert "warnings" not in envelope
    assert (h.root / "stores" / "corp.yaml").is_file()

    listed = h.http.get(f"{PREFIX}/stores")
    assert listed.status_code == 200
    body = listed.json()
    assert len(body) == 1
    summary = body[0]
    assert set(summary) == {
        "id",
        "title",
        "kind",
        "endpoint",
        "namespace",
        "pathPrefix",
        "auth",
        "ca",
        "file",
        "baseHash",
        "publicationCount",
        "credentialPresent",
    }
    assert summary["id"] == "corp"
    assert summary["title"] == "Corp Nexus"
    assert summary["kind"] == "oci"
    assert summary["endpoint"] == "nexus.corp.local:8443"
    assert summary["namespace"] == "sbx"
    assert summary["pathPrefix"] is None
    assert summary["auth"] == {"method": "credentials", "username": "sbx-deploy"}
    assert summary["ca"] is None
    assert summary["file"] is None
    assert summary["baseHash"] == envelope["hash"]
    assert summary["publicationCount"] == 0
    assert summary["credentialPresent"] is False

    detail = h.http.get(f"{PREFIX}/stores/corp")
    assert detail.status_code == 200
    assert detail.json()["hash"] == envelope["hash"]
    assert detail.json()["document"]["title"] == "Corp Nexus"

    updated_document = dict(document)
    updated_document["title"] = "Corp Nexus Updated"
    updated = h.http.put(
        f"{PREFIX}/stores/corp",
        json={"document": updated_document, "baseHash": envelope["hash"]},
        headers=STATE_HEADER_ONLY,
    )
    assert updated.status_code == 200
    assert updated.json()["document"]["title"] == "Corp Nexus Updated"
    assert updated.json()["hash"] != envelope["hash"]
    assert h.http.get(f"{PREFIX}/stores").json()[0]["title"] == "Corp Nexus Updated"

    stale = h.http.put(
        f"{PREFIX}/stores/corp",
        json={"document": _oci_document(), "baseHash": envelope["hash"]},
        headers=STATE_HEADER_ONLY,
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "library.file_changed"

    created_file = h.http.put(
        f"{PREFIX}/stores/tars",
        json={"document": _file_document()},
        headers=STATE_HEADER_ONLY,
    )
    assert created_file.status_code == 200
    by_id = {item["id"]: item for item in h.http.get(f"{PREFIX}/stores").json()}
    assert by_id["tars"]["kind"] == "file"
    assert by_id["tars"]["file"] == {"type": "nexus-raw", "repository": "templates"}
    assert by_id["tars"]["pathPrefix"] == "/repository/sbx-templates"
    assert by_id["tars"]["credentialPresent"] is False

    rejected = h.http.put(
        f"{PREFIX}/stores/bad",
        json={"document": _file_document(endpoint="nexus.corp.local")},
        headers=STATE_HEADER_ONLY,
    )
    assert rejected.status_code == 400
    error = rejected.json()["error"]
    assert error["code"] == "library.validation_failed"
    assert any(
        detail["code"] == "store.endpoint_invalid" and detail["key"] == "endpoint"
        for detail in error["details"]
    )
    assert not (h.root / "stores" / "bad.yaml").exists()

    bad_name = h.http.get(f"{PREFIX}/stores/bad%20name")
    assert bad_name.status_code == 400
    assert bad_name.json()["error"]["code"] == "store.name_invalid"
    bad_put = h.http.put(
        f"{PREFIX}/stores/bad%20name",
        json={"document": _oci_document()},
        headers=STATE_HEADER_ONLY,
    )
    assert bad_put.status_code == 400
    assert bad_put.json()["error"]["code"] == "store.name_invalid"

    missing = h.http.get(f"{PREFIX}/stores/ghost")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "store.not_found"
    assert missing.json()["error"]["params"] == {"value": "ghost"}
    missing_delete = h.http.delete(f"{PREFIX}/stores/ghost", headers=STATE_HEADER_ONLY)
    assert missing_delete.status_code == 404
    assert missing_delete.json()["error"]["code"] == "store.not_found"

    deleted = h.http.delete(f"{PREFIX}/stores/corp", headers=STATE_HEADER_ONLY)
    assert deleted.status_code == 204
    assert deleted.content == b""
    assert not (h.root / "stores" / "corp.yaml").exists()
    assert h.http.get(f"{PREFIX}/stores/corp").status_code == 404
    assert [item["id"] for item in h.http.get(f"{PREFIX}/stores").json()] == ["tars"]


def test_certificate_used_by_store_is_protected(harness: Harness) -> None:
    h = harness
    h.library.current().write_certificate(
        "corp-ca",
        b"-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n",
    )
    created = h.http.put(
        f"{PREFIX}/stores/corp",
        json={"document": _oci_document(ca="corp-ca")},
        headers=STATE_HEADER_ONLY,
    )
    assert created.status_code == 200
    assert created.json()["document"]["ca"] == "corp-ca"

    in_use = h.http.delete(f"{PREFIX}/certificates/corp-ca", headers=STATE_HEADER_ONLY)
    assert in_use.status_code == 409
    error = in_use.json()["error"]
    assert error["code"] == "certificate.in_use"
    assert error["params"]["usedBy"] == "store:corp"
    assert (h.root / "certs" / "corp-ca.pem").is_file()
    assert h.http.get(f"{PREFIX}/stores/corp").status_code == 200
    assert [item["id"] for item in h.http.get(f"{PREFIX}/stores").json()] == ["corp"]

    assert h.http.delete(f"{PREFIX}/stores/corp", headers=STATE_HEADER_ONLY).status_code == 204
    assert (
        h.http.delete(f"{PREFIX}/certificates/corp-ca", headers=STATE_HEADER_ONLY).status_code
        == 204
    )
    assert not (h.root / "certs" / "corp-ca.pem").exists()


def test_put_store_secret_is_not_echoed_and_delete_cleans(harness: Harness) -> None:
    h = harness
    created = h.http.put(
        f"{PREFIX}/stores/corp",
        json={"document": _oci_document(), "secret": MARKER},
        headers=STATE_HEADER_ONLY,
    )
    assert created.status_code == 200
    assert MARKER not in created.text
    envelope = created.json()
    assert "secret" not in envelope
    assert "secret" not in envelope["document"]
    assert h.credentials.data[registry_password_key("corp")] == MARKER
    assert h.sbx.registry_sets == [
        (
            RegistrySecretSpec(registry=HOST, username="sbx-deploy", force=False),
            MARKER,
        )
    ]

    listed = h.http.get(f"{PREFIX}/stores")
    assert listed.status_code == 200
    assert MARKER not in listed.text
    summary = listed.json()[0]
    assert summary["credentialPresent"] is True

    # Правка без нового ключа сохраняет ключ и не повторяет секрет в истории.
    updated_document = dict(envelope["document"])
    updated_document["title"] = "Corp Nexus Updated"
    updated = h.http.put(
        f"{PREFIX}/stores/corp",
        json={"document": updated_document, "baseHash": envelope["hash"]},
        headers=STATE_HEADER_ONLY,
    )
    assert updated.status_code == 200
    assert MARKER not in updated.text
    assert h.credentials.data[registry_password_key("corp")] == MARKER

    for path in h.root.rglob("*"):
        if path.is_file():
            assert MARKER not in path.read_text(encoding="utf-8", errors="replace"), path
    for path in h.data_dir.rglob("*"):
        if path.is_file():
            assert MARKER not in path.read_text(encoding="utf-8", errors="replace"), path

    deleted = h.http.delete(f"{PREFIX}/stores/corp", headers=STATE_HEADER_ONLY)
    assert deleted.status_code == 204
    assert h.sbx.registry_removed == [HOST]
    assert registry_password_key("corp") not in h.credentials.data
    assert not (h.root / "stores" / "corp.yaml").exists()
    assert h.http.get(f"{PREFIX}/stores/corp").status_code == 404


def test_put_anonymous_removes_stored_secret(harness: Harness) -> None:
    h = harness
    created = h.http.put(
        f"{PREFIX}/stores/corp",
        json={"document": _oci_document(), "secret": MARKER},
        headers=STATE_HEADER_ONLY,
    )
    assert created.status_code == 200
    envelope = created.json()

    anonymous = h.http.put(
        f"{PREFIX}/stores/corp",
        json={
            "document": _oci_document(auth={"method": "anonymous"}),
            "baseHash": envelope["hash"],
        },
        headers=STATE_HEADER_ONLY,
    )
    assert anonymous.status_code == 200
    assert anonymous.json()["document"]["auth"]["method"] == "anonymous"
    assert registry_password_key("corp") not in h.credentials.data
    listed = h.http.get(f"{PREFIX}/stores").json()[0]
    assert listed["credentialPresent"] is False


def test_put_store_rejects_invalid_secret(harness: Harness) -> None:
    h = harness
    empty = h.http.put(
        f"{PREFIX}/stores/corp",
        json={"document": _oci_document(), "secret": ""},
        headers=STATE_HEADER_ONLY,
    )
    assert empty.status_code == 400
    assert MARKER not in empty.text
    error = empty.json()["error"]
    assert error["code"] == "store.secret_invalid"
    assert not (h.root / "stores" / "corp.yaml").exists()
    assert h.credentials.data == {}

    anonymous = h.http.put(
        f"{PREFIX}/stores/corp",
        json={
            "document": _oci_document(auth={"method": "anonymous"}),
            "secret": MARKER,
        },
        headers=STATE_HEADER_ONLY,
    )
    assert anonymous.status_code == 400
    assert anonymous.json()["error"]["code"] == "store.secret_invalid"
    assert MARKER not in anonymous.text
    assert not (h.root / "stores" / "corp.yaml").exists()


def _wait_operation(h: Harness, operation_id: str, timeout: float = 8.0) -> Any:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        operation = h.composition.engine.get(operation_id)
        if operation is not None and operation.status in {
            OperationStatus.SUCCEEDED,
            OperationStatus.FAILED,
            OperationStatus.INTERRUPTED,
        }:
            return operation
        time.sleep(0.02)
    raise AssertionError("operation never reached a terminal state")


class _FakeOciClient:
    """Подделка OCI-клиента для контрактных маршрутов хранилищ."""

    def __init__(self) -> None:
        self.exists = False
        self.closed = False
        self.tag_calls: list[tuple[str, str]] = []
        self.publish_calls: list[tuple[str, str, Any]] = []
        self.publish_digest = "sha256:" + "d" * 64
        self.publish_size = 42

    async def aclose(self) -> None:
        self.closed = True

    async def check_steps(self) -> list[StepResult]:
        return [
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

    async def list_releases(
        self,
        *,
        is_cancelled: Any = None,
        on_progress: Any = None,
    ) -> list[ReleaseInfo]:
        del is_cancelled, on_progress
        passport = ReleasePassport(
            schema=1,
            image="opencode",
            version="0.1.0",
            title="OpenCode",
            agent_kind="opencode",
            server_port=4096,
            network_allow=["opencode.ai:443"],
            env=[],
            certificates=[],
            sbx_version="v0.56.0",
            library_schema=1,
            created_at="2026-12-18T10:00:00.000Z",
        )
        return [
            ReleaseInfo(
                image="opencode",
                version="0.1.0",
                title="OpenCode",
                tag="0.1.0",
                digest="sha256:" + "a" * 64,
                repository="sbx/opencode",
                size=123,
                created_at="2026-12-18T10:00:00.000Z",
                passport=passport,
            )
        ]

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
    ) -> PublishResult:
        del is_cancelled
        self.publish_calls.append((image, version, passport))
        if progress is not None:
            progress(0, self.publish_size)
            progress(self.publish_size, self.publish_size)
        return PublishResult(
            image=image,
            version=version,
            tag=version,
            repository=f"sbx/{image}",
            digest=self.publish_digest,
            size=self.publish_size,
            url=f"{HOST}/sbx/{image}:{version}",
            manifest_media_type=OCI_MANIFEST_MEDIA_TYPE,
            uploaded_blobs=1,
            skipped_blobs=0,
        )

    async def get_manifest_digest(self, image: str, version: str) -> str | None:
        del image, version
        return self.publish_digest


class _FakeFileClient:
    """Подделка файлового клиента: выпуск с паспортом и скачивание."""

    def __init__(self, passport: ReleasePassport, content: bytes) -> None:
        self.passport = passport
        self.content = content
        self.closed = False

    async def aclose(self) -> None:
        self.closed = True

    async def check_steps(self) -> list[Any]:
        return []

    async def list_releases(self) -> list[Any]:
        return []

    async def head(self, image: str, version: str) -> FileStoreHead:
        return FileStoreHead(image=image, version=version, exists=False)

    async def fetch(
        self,
        image: str,
        version: str,
        dest_tar_path: Path | str,
        *,
        progress: Any = None,
        is_cancelled: Any = None,
    ) -> FileStoreFetchResult:
        del progress, is_cancelled
        Path(dest_tar_path).write_bytes(self.content)
        return FileStoreFetchResult(
            image=image,
            version=version,
            size=len(self.content),
            sha256=hashlib.sha256(self.content).hexdigest(),
            manifest=manifest_json_for_passport(self.passport),
        )


def test_check_catalog_preview_and_publications_routes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    h = Harness(tmp_path)
    fake = _FakeOciClient()
    monkeypatch.setattr(operations_module, "build_store_client", lambda store, **kw: fake)
    with h:
        created = h.http.put(
            f"{PREFIX}/stores/corp",
            json={"document": _oci_document(auth={"method": "anonymous"})},
            headers=STATE_HEADER_ONLY,
        )
        assert created.status_code == 200

        checked = h.http.post(f"{PREFIX}/stores/corp/check", headers=STATE_HEADER_ONLY)
        assert checked.status_code == 202
        body = checked.json()
        assert body["type"] == "store.check"
        assert body["object"] == "corp"
        assert body["queueClass"] == "store:corp"
        assert body["params"] is None
        final = _wait_operation(h, body["id"])
        assert final.status is OperationStatus.SUCCEEDED
        assert [step.id for step in final.steps] == ["dns", "tls", "auth", "catalog"]
        assert [step.status.value for step in final.steps] == [
            "succeeded",
            "succeeded",
            "succeeded",
            "skipped",
        ]
        assert final.steps[2].detail["code"] == "store.step.auth_required"
        assert final.steps[2].detail["authRequired"] is True

        catalog = h.http.get(f"{PREFIX}/stores/corp/catalog")
        assert catalog.status_code == 200
        payload = catalog.json()
        assert payload["store"] == "corp"
        assert payload["checkedAt"].endswith("Z")
        assert len(payload["items"]) == 1
        item = payload["items"][0]
        assert item == {
            "image": "opencode",
            "version": "0.1.0",
            "title": "OpenCode",
            "size": 123,
            "createdAt": "2026-12-18T10:00:00.000Z",
            "digest": "sha256:" + "a" * 64,
            "reference": f"{HOST}/sbx/opencode:0.1.0",
            "present": False,
            "published": False,
        }

        preview = h.http.get(f"{PREFIX}/stores/corp/publish-preview", params={"image": "opencode"})
        assert preview.status_code == 200
        preview_body = preview.json()
        assert preview_body["store"] == "corp"
        assert preview_body["storeTitle"] == "Corp Nexus"
        assert preview_body["image"] == "opencode"
        assert preview_body["version"] == "0.1.0"
        assert preview_body["title"] == "OpenCode"
        assert preview_body["anonymous"] is True
        assert preview_body["passport"]["image"] == "opencode"
        assert preview_body["passport"]["size"] is None
        assert preview_body["passport"]["sha256"] is None

        missing_preview = h.http.get(
            f"{PREFIX}/stores/ghost/publish-preview", params={"image": "opencode"}
        )
        assert missing_preview.status_code == 404
        assert missing_preview.json()["error"]["code"] == "store.not_found"
        missing_image = h.http.get(
            f"{PREFIX}/stores/corp/publish-preview", params={"image": "ghost"}
        )
        assert missing_image.status_code == 404
        assert missing_image.json()["error"]["code"] == "render.image_not_found"

        unconfirmed = h.http.post(
            f"{PREFIX}/stores/corp/publish",
            json={"image": "opencode", "replace": True},
            headers=STATE_HEADER_ONLY,
        )
        assert unconfirmed.status_code == 400
        assert unconfirmed.json()["error"]["code"] == "store.replace_unconfirmed"

        fake.exists = True
        exists = h.http.post(
            f"{PREFIX}/stores/corp/publish",
            json={"image": "opencode"},
            headers=STATE_HEADER_ONLY,
        )
        assert exists.status_code == 409
        error = exists.json()["error"]
        assert error["code"] == "store.tag_exists"
        assert error["params"] == {"image": "opencode", "version": "0.1.0"}
        fake.exists = False

        missing_publish = h.http.post(
            f"{PREFIX}/stores/ghost/publish",
            json={"image": "opencode"},
            headers=STATE_HEADER_ONLY,
        )
        assert missing_publish.status_code == 404
        assert missing_publish.json()["error"]["code"] == "store.not_found"

        bound = h.library.current()
        image_model = bound.read_document("image", "opencode").model
        assert isinstance(image_model, Image)
        PublicationStore(h.data_dir).record(
            Publication(
                library=bound.id,
                store="corp",
                image="opencode",
                version="0.1.0",
                title="OpenCode",
                reference=f"{HOST}/sbx/opencode:0.1.0",
                digest="sha256:" + "a" * 64,
                size=123,
                published_at=utcnow(),
                source_hash=source_hash_for_image(image_model),
            )
        )
        stores = h.http.get(f"{PREFIX}/stores").json()
        assert stores[0]["publicationCount"] == 1
        publications = h.http.get(f"{PREFIX}/publications", params={"image": "opencode"})
        assert publications.status_code == 200
        views = publications.json()
        assert len(views) == 1
        assert views[0]["store"] == "corp"
        assert views[0]["storeTitle"] == "Corp Nexus"
        assert views[0]["stale"] is False


def test_publications_corrupt_file_is_409_and_records_survive_restore(tmp_path: Path) -> None:
    h = Harness(tmp_path)
    with h:
        bound = h.library.current()
        image_model = bound.read_document("image", "opencode").model
        assert isinstance(image_model, Image)
        store = PublicationStore(h.data_dir)
        store.record(
            Publication(
                library=bound.id,
                store="corp",
                image="opencode",
                version="0.1.0",
                title="OpenCode",
                reference=f"{HOST}/sbx/opencode:0.1.0",
                digest="sha256:" + "a" * 64,
                size=123,
                published_at=utcnow(),
                source_hash=source_hash_for_image(image_model),
            )
        )
        valid = store.path.read_text(encoding="utf-8")
        store.path.write_text("{broken", encoding="utf-8")

        response = h.http.get(f"{PREFIX}/publications")

        assert response.status_code == 409
        error = response.json()["error"]
        assert error["code"] == "store.storage_corrupt"
        assert error["params"] == {"file": "publications.json", "kind": "publications"}
        backups = list(store.path.parent.glob("publications.json.corrupt-*"))
        assert len(backups) == 1
        assert backups[0].read_text(encoding="utf-8") == "{broken"

        store.path.write_text(valid, encoding="utf-8")
        restored = h.http.get(f"{PREFIX}/publications")
        assert restored.status_code == 200
        views = restored.json()
        assert len(views) == 1
        assert views[0]["image"] == "opencode"
        assert views[0]["version"] == "0.1.0"


def test_catalog_invalid_store_config_is_coded_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    h = Harness(tmp_path)

    def broken(store: Any, **kwargs: Any) -> Any:
        del store, kwargs
        raise ValueError("invalid registry endpoint")

    monkeypatch.setattr(operations_module, "build_store_client", broken)
    with h:
        created = h.http.put(
            f"{PREFIX}/stores/corp",
            json={"document": _oci_document(auth={"method": "anonymous"})},
            headers=STATE_HEADER_ONLY,
        )
        assert created.status_code == 200

        response = h.http.get(f"{PREFIX}/stores/corp/catalog")

        assert response.status_code == 409
        error = response.json()["error"]
        assert error["code"] == "store.config_invalid"
        assert error["params"] == {"store": "corp", "reason": "ValueError"}


def test_catalog_timeout_route_is_502(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    h = Harness(tmp_path)

    class SlowClient:
        async def list_releases(
            self,
            *,
            is_cancelled: Any = None,
            on_progress: Any = None,
        ) -> list[Any]:
            del is_cancelled, on_progress
            await asyncio.sleep(1.0)
            return []

        async def aclose(self) -> None:
            return None

    def slow_factory(store: Any, **kwargs: Any) -> Any:
        del store, kwargs
        return SlowClient()

    monkeypatch.setattr(operations_module, "build_store_client", slow_factory)
    monkeypatch.setattr(operations_module, "CATALOG_TIMEOUT_S", 0.05)
    with h:
        created = h.http.put(
            f"{PREFIX}/stores/corp",
            json={"document": _oci_document(auth={"method": "anonymous"})},
            headers=STATE_HEADER_ONLY,
        )
        assert created.status_code == 200

        started = time.monotonic()
        response = h.http.get(f"{PREFIX}/stores/corp/catalog")
        elapsed = time.monotonic() - started

        assert response.status_code == 502
        error = response.json()["error"]
        assert error["code"] == "store.catalog_timeout"
        assert error["params"] == {"store": "corp", "timeout": 1}
        assert elapsed < 0.8


def test_publish_and_fetch_routes_run_operations(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sbx = StubClient()
    sbx.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    sbx.load_adds_template = template("docker.io/library/imported", "1.0.0", "sha256:loaded")
    content = b"imported-tar"
    passport = ReleasePassport(
        schema=1,
        image="imported",
        version="1.0.0",
        title="Imported",
        agent_kind="shell",
        server_port=4096,
        network_allow=[],
        env=[],
        certificates=[],
        sbx_version="v0.56.0",
        library_schema=1,
        created_at="2026-12-18T10:00:00.000Z",
        size=len(content),
        sha256=hashlib.sha256(content).hexdigest(),
    )
    oci = _FakeOciClient()
    oci.publish_digest = "sha256:" + "d" * 64
    oci.publish_size = 42
    file_client = _FakeFileClient(passport, content)

    def build(store: Any, **kwargs: Any) -> Any:
        del kwargs
        return oci if store.kind == "oci" else file_client

    monkeypatch.setattr(operations_module, "build_store_client", build)
    h = Harness(tmp_path, sbx=sbx)
    with h:
        for store_id, document in (
            ("corp", _oci_document(auth={"method": "anonymous"})),
            ("files", _file_document()),
        ):
            saved = h.http.put(
                f"{PREFIX}/stores/{store_id}",
                json={"document": document},
                headers=STATE_HEADER_ONLY,
            )
            assert saved.status_code == 200

        published = h.http.post(
            f"{PREFIX}/stores/corp/publish",
            json={"image": "opencode"},
            headers=STATE_HEADER_ONLY,
        )
        assert published.status_code == 202
        publish_op = published.json()
        assert publish_op["type"] == "store.publish"
        assert publish_op["object"] == "corp"
        assert publish_op["queueClass"] == "store:corp"
        assert publish_op["params"] is None
        final = _wait_operation(h, publish_op["id"])
        assert final.status is OperationStatus.SUCCEEDED
        assert [step.id for step in final.steps] == [
            "prepare",
            "passport",
            "upload",
            "verify",
            "record",
        ]
        assert len(oci.publish_calls) == 1
        assert oci.publish_calls[0][0] == "opencode"
        assert oci.publish_calls[0][2] is not None
        publications = h.http.get(f"{PREFIX}/publications")
        assert publications.status_code == 200
        records = publications.json()
        assert len(records) == 1
        assert records[0]["reference"] == f"{HOST}/sbx/opencode:0.1.0"
        assert records[0]["digest"] == oci.publish_digest
        counts = {
            item["id"]: item["publicationCount"] for item in h.http.get(f"{PREFIX}/stores").json()
        }
        assert counts == {"corp": 1, "files": 0}

        fetched = h.http.post(
            f"{PREFIX}/stores/files/fetch",
            json={"image": "imported", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )
        assert fetched.status_code == 202
        fetch_op = fetched.json()
        assert fetch_op["type"] == "store.fetch"
        assert fetch_op["object"] == "files"
        assert fetch_op["queueClass"] == "store:files"
        fetch_final = _wait_operation(h, fetch_op["id"])
        assert fetch_final.status is OperationStatus.SUCCEEDED
        assert [step.id for step in fetch_final.steps] == [
            "download",
            "verify",
            "load",
            "image",
        ]
        imported = h.http.get(f"{PREFIX}/images/imported")
        assert imported.status_code == 200
        assert imported.json()["document"]["title"] == "Imported"

        again = h.http.post(
            f"{PREFIX}/stores/files/fetch",
            json={"image": "imported", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )
        assert again.status_code == 409
        assert again.json()["error"]["code"] == "store.already_present"
        assert again.json()["error"]["params"] == {"image": "imported", "version": "1.0.0"}


def test_store_operations_in_demo_are_409(tmp_path: Path) -> None:
    h = Harness(tmp_path, demo=True)
    with h:
        catalog = h.http.get(f"{PREFIX}/stores/corp/catalog")
        assert catalog.status_code == 409
        assert catalog.json()["error"]["code"] == "system.demo"
        checked = h.http.post(f"{PREFIX}/stores/corp/check", headers=STATE_HEADER_ONLY)
        assert checked.status_code == 409
        assert checked.json()["error"]["code"] == "system.demo"


def test_store_operations_without_sbx_are_503(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    scrubber = SecretScrubber()
    state = AppState(
        version="0.1.0.dev0",
        config=AppConfig.create(data_dir=data_dir, demo=False),
        settings=SettingsStore(data_dir / "settings.json"),
        auth=AuthService(BOOTSTRAP, scrubber=scrubber),
        scrubber=scrubber,
        policy=SecurityPolicy(port=PORT),
        port=PORT,
        started_at=utcnow(),
        webui_dir=data_dir / "webui",
    )
    library = LibraryService(state.settings)
    library.create_library(tmp_path / "lib", "Тест")
    from sbx_studio.events.bus import EventBus

    engine = OperationEngine(
        EventBus(),
        OperationLogs(data_dir / "ops"),
        OperationHistory(data_dir / "ops"),
        scrubber,
    )
    credentials = FakeCredentials()
    part = build_stores_part(
        library,
        engine=engine,
        data_dir=data_dir,
        credentials=credentials.as_store(),
        scrubber=scrubber,
        client_provider=lambda: None,
        demo=False,
    )
    versioned = APIRouter()
    versioned.include_router(part.router, prefix=PREFIX)
    app = create_app(state, extra_routers=[versioned])
    with TestClient(app, base_url=f"http://127.0.0.1:{PORT}") as http:
        ticket = http.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()["ticket"]
        assert (
            http.post(
                f"{PREFIX}/auth/session",
                json={"ticket": ticket},
                headers=STATE_HEADER_ONLY,
            ).status_code
            == 204
        )
        saved = http.put(
            f"{PREFIX}/stores/corp",
            json={"document": _oci_document(auth={"method": "anonymous"})},
            headers=STATE_HEADER_ONLY,
        )
        assert saved.status_code == 200
        publish = http.post(
            f"{PREFIX}/stores/corp/publish",
            json={"image": "opencode"},
            headers=STATE_HEADER_ONLY,
        )
        assert publish.status_code == 503
        assert publish.json()["error"]["code"] == "system.no_sbx"
        fetch = http.post(
            f"{PREFIX}/stores/corp/fetch",
            json={"image": "opencode", "version": "0.1.0"},
            headers=STATE_HEADER_ONLY,
        )
        assert fetch.status_code == 503
        assert fetch.json()["error"]["code"] == "system.no_sbx"


__all__ = ["Harness"]
