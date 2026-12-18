"""Контракт маршрутов хранилищ образов: CRUD, статусы, заголовок состояния и сеанс (T-3.1.1).

Приложение собрано настоящим корнем композиции (`compose`): служба хранилищ
работает от библиотеки; клиент `sbx` — подделка на записях репозитория и для
маршрутов хранилищ не вызывается.
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from unit.profiles.fakes import FakeCredentials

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
from sbx_studio.library.service import LibraryService
from sbx_studio.platform.credentials import registry_password_key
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

    def __init__(self, tmp_path: Path) -> None:
        self.data_dir = tmp_path / "data"
        self.credentials = FakeCredentials()
        self.sbx = _SecretFakeSbx(RecordStore(FIXTURES))
        scrubber = SecretScrubber()
        settings = SettingsStore(self.data_dir / "settings.json")
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=self.data_dir),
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
