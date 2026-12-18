"""Юнит-тесты StoreService: сводки, документ, baseHash, удаление и ссылка на сертификат."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from sbx_studio.certificates.service import CertificateService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.models import Store
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.registry.stores import StoreService, StoreSummary
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore


def _setup(tmp_path: Path, **kwargs: Any) -> tuple[StoreService, LibraryService]:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib", "Test library")
    return StoreService(library, **kwargs), library


def _root(library: LibraryService) -> Path:
    return library.current().root


def _engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "ops"),
        OperationHistory(tmp_path / "ops"),
        SecretScrubber(),
        cancel_grace=0.5,
    )


def oci_document(**overrides: Any) -> dict[str, Any]:
    data: dict[str, Any] = {
        "schema": 1,
        "title": "Corp Nexus",
        "kind": "oci",
        "endpoint": "nexus.corp.local:8443",
        "namespace": "sbx",
        "auth": {"method": "credentials", "username": "sbx-deploy"},
    }
    data.update(overrides)
    return data


def file_document(**overrides: Any) -> dict[str, Any]:
    data: dict[str, Any] = {
        "schema": 1,
        "title": "Резервные тары",
        "kind": "file",
        "endpoint": "https://nexus.corp.local",
        "namespace": "sbx-images",
        "pathPrefix": "/repository/sbx-templates",
        "auth": {"method": "anonymous"},
        "file": {"type": "nexus-raw", "repository": "templates"},
    }
    data.update(overrides)
    return data


def _caught(action: Any) -> CodeError:
    try:
        action()
    except CodeError as error:
        return error
    raise AssertionError("expected CodeError")


def test_list_oci_and_file_summaries(tmp_path: Path) -> None:
    service, library = _setup(tmp_path)
    assert service.list_stores() == []

    created = service.write_store("corp", oci_document(), None)
    assert created.model.title == "Corp Nexus"
    assert (_root(library) / "stores" / "corp.yaml").is_file()
    assert not (_root(library) / ".studio" / "history" / "stores" / "corp.yaml.1").exists()

    service.write_store("tars", file_document(), None)
    summaries = service.list_stores()
    assert [item.id for item in summaries] == ["corp", "tars"]

    corp, tars = summaries
    assert isinstance(corp, StoreSummary)
    assert corp.title == "Corp Nexus"
    assert corp.kind == "oci"
    assert corp.endpoint == "nexus.corp.local:8443"
    assert corp.namespace == "sbx"
    assert corp.path_prefix is None
    assert corp.auth.method == "credentials"
    assert corp.auth.username == "sbx-deploy"
    assert corp.ca is None and corp.file is None
    assert corp.base_hash == created.hash
    assert corp.publication_count == 0
    assert corp.credential_present is None

    assert tars.title == "Резервные тары"
    assert tars.kind == "file"
    assert tars.endpoint == "https://nexus.corp.local"
    assert tars.namespace == "sbx-images"
    assert tars.path_prefix == "/repository/sbx-templates"
    assert tars.auth.method == "anonymous"
    assert tars.file is not None
    assert tars.file.type == "nexus-raw"
    assert tars.file.repository == "templates"
    assert tars.credential_present is False


def test_read_write_update_and_stale_base_hash(tmp_path: Path) -> None:
    service, library = _setup(tmp_path)
    created = service.write_store("corp", oci_document(), None)
    read = service.read_store("corp")
    assert read.hash == created.hash
    document = read.document_json()
    assert document["title"] == "Corp Nexus"
    assert document["kind"] == "oci"
    assert document["pathPrefix"] is None
    assert document["file"] is None

    updated = service.write_store("corp", oci_document(title="Обновлённый"), created.hash)
    assert updated.hash != created.hash
    assert updated.model.title == "Обновлённый"
    assert service.list_stores()[0].title == "Обновлённый"
    assert (_root(library) / ".studio" / "history" / "stores" / "corp.yaml.1").is_file()

    stale = _caught(lambda: service.write_store("corp", oci_document(), created.hash))
    assert stale.body.code == "library.file_changed"
    assert stale.body.params == {"file": "stores/corp.yaml"}
    no_hash = _caught(lambda: service.write_store("corp", oci_document(), None))
    assert no_hash.body.code == "library.file_changed"
    assert service.read_store("corp").hash == updated.hash


def test_missing_and_invalid_names(tmp_path: Path) -> None:
    service, _library = _setup(tmp_path)
    missing = _caught(lambda: service.read_store("ghost"))
    assert missing.body.code == "store.not_found"
    assert missing.body.params == {"value": "ghost"}
    missing_delete = _caught(lambda: service.delete_store("ghost"))
    assert missing_delete.body.code == "store.not_found"
    assert missing_delete.body.params == {"value": "ghost"}

    for action in (
        lambda: service.read_store("bad name"),
        lambda: service.write_store("bad name", oci_document(), None),
        lambda: service.delete_store("bad name"),
    ):
        error = _caught(action)
        assert error.body.code == "store.name_invalid"
        assert error.body.params == {"name": "bad name"}


def test_create_validates_document_through_library(tmp_path: Path) -> None:
    service, library = _setup(tmp_path)
    error = _caught(
        lambda: service.write_store("fresh", file_document(endpoint="nexus.corp.local"), None)
    )
    assert error.body.code == "library.validation_failed"
    assert any(detail.code == "store.endpoint_invalid" for detail in error.body.details)
    assert not (_root(library) / "stores" / "fresh.yaml").exists()


def test_credential_present_port(tmp_path: Path) -> None:
    seen: list[Store] = []

    def present(store: Store) -> bool:
        seen.append(store)
        return store.auth.method == "credentials"

    service, _library = _setup(tmp_path, credential_present=present)
    service.write_store("corp", oci_document(), None)
    service.write_store("tars", file_document(), None)

    by_id = {item.id: item for item in service.list_stores()}
    assert by_id["corp"].credential_present is True
    assert by_id["tars"].credential_present is False
    # Для анонимного входа порт не нужен: ключа нет по определению.
    assert [store.title for store in seen] == ["Corp Nexus"]


def test_delete_connection_only_removes_library_file(tmp_path: Path) -> None:
    service, library = _setup(tmp_path)
    service.write_store("corp", oci_document(), None)
    service.write_store("tars", file_document(), None)
    remote = tmp_path / "remote-store"
    remote.mkdir()
    (remote / "corp.yaml").write_text("release: retained\n", encoding="utf-8")
    service.write_store("corp", oci_document(title="Обновлённый"), service.read_store("corp").hash)

    service.delete_store("corp")

    assert not (_root(library) / "stores" / "corp.yaml").exists()
    assert (_root(library) / "stores" / "tars.yaml").is_file()
    assert (_root(library) / "library.yaml").is_file()
    assert (_root(library) / ".studio" / "history" / "stores" / "corp.yaml.1").is_file()
    assert (remote / "corp.yaml").read_text(encoding="utf-8") == "release: retained\n"
    assert [item.id for item in service.list_stores()] == ["tars"]
    assert _caught(lambda: service.read_store("corp")).body.code == "store.not_found"


def test_store_ca_reference_protects_certificate_and_delete_is_safe(tmp_path: Path) -> None:
    service, library = _setup(tmp_path)
    bound = library.current()
    bound.write_certificate(
        "corp-ca", b"-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n"
    )
    service.write_store("corp", oci_document(ca="corp-ca"), None)
    assert bound.validate().ok

    certificates = CertificateService(engine=_engine(tmp_path), library=library, client=None)
    in_use = _caught(lambda: certificates.delete_certificate("corp-ca"))
    assert in_use.body.code == "certificate.in_use"
    assert in_use.body.params["usedBy"] == "store:corp"
    assert (_root(library) / "certs" / "corp-ca.pem").is_file()
    assert service.read_store("corp").model.ca == "corp-ca"
    assert [item.id for item in service.list_stores()] == ["corp"]

    service.delete_store("corp")
    certificates.delete_certificate("corp-ca")
    assert not (_root(library) / "certs" / "corp-ca.pem").exists()


def test_store_survives_external_certificate_removal(tmp_path: Path) -> None:
    service, library = _setup(tmp_path)
    bound = library.current()
    bound.write_certificate(
        "corp-ca", b"-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n"
    )
    service.write_store("corp", oci_document(ca="corp-ca"), None)
    assert bound.validate().ok

    # Сертификат удалён в обход службы (правка файлов библиотеки вручную):
    # чтение и список хранилищ продолжают работать, проверка указывает на пропажу.
    bound.delete_certificate("corp-ca")
    assert service.read_store("corp").model.ca == "corp-ca"
    assert [item.id for item in service.list_stores()] == ["corp"]
    issues = bound.validate().issues
    store_issues = [issue for issue in issues if issue.file == "stores/corp.yaml"]
    assert [(issue.code, issue.key, issue.params) for issue in store_issues] == [
        ("certificate.not_found", "ca", {"value": "corp-ca"})
    ]
