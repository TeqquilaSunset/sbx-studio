"""Юнит-тесты StoreService: сводки, документ, baseHash, удаление и ссылка на сертификат."""

from __future__ import annotations

from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.certificates.service import CertificateService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.models import Store
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.platform.credentials import credential_failure_reason, registry_password_key
from sbx_studio.registry.launches import LaunchRecord, LaunchRecordStore
from sbx_studio.registry.publications import Publication, PublicationStore
from sbx_studio.registry.stores import StoreService, StoreSummary
from sbx_studio.sbx.commands.secrets import RegistrySecretSpec, SecretsApi
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

MARKER = "registry-secret-MARKER-1234567890abcdef"
NEW_MARKER = "registry-secret-NEW-0987654321fedcba"


class FakeCredentials:
    """Хранилище учётных данных в памяти с переключателями сбоев."""

    def __init__(self, *, available: bool = True) -> None:
        self.available_flag = available
        self.fail_get = False
        self.fail_set = False
        self.fail_delete = False
        self.set_error: BaseException | None = None
        self.data: dict[str, str] = {}
        self.calls: list[tuple[str, str]] = []

    def available(self) -> bool:
        return self.available_flag

    def get(self, key: str) -> str | None:
        self.calls.append(("get", key))
        if self.fail_get:
            raise RuntimeError("get failed")
        return self.data.get(key)

    def set(self, key: str, value: str) -> None:
        self.calls.append(("set", key))
        if self.fail_set:
            raise RuntimeError("set failed")
        if self.set_error is not None:
            raise self.set_error
        self.data[key] = value

    def delete(self, key: str) -> None:
        self.calls.append(("delete", key))
        if self.fail_delete:
            raise RuntimeError("delete failed")
        self.data.pop(key, None)


class FakeSecrets:
    """Клиент sbx в памяти: запоминает вызовы ключей реестра и умеет падать."""

    def __init__(self) -> None:
        self.set_calls: list[tuple[RegistrySecretSpec, str]] = []
        self.removed: list[str] = []
        self.set_error: BaseException | None = None
        self.remove_error: BaseException | None = None
        self.hosts: dict[str, tuple[str | None, str]] = {}

    def set_registry_secret(
        self,
        spec: RegistrySecretSpec,
        value: str,
        *,
        on_output: Any = None,
    ) -> None:
        del on_output
        self.set_calls.append((spec, value))
        if self.set_error is not None:
            raise self.set_error
        if spec.registry in self.hosts and not spec.force:
            raise SbxError(
                "sbx.command_failed",
                {"args": ["secret", "set", "--registry", spec.registry], "exitCode": 1},
                "registry credential already exists; use --force to overwrite",
            )
        self.hosts[spec.registry] = (spec.username, value)

    def remove_registry_secret(self, registry: str, *, on_output: Any = None) -> None:
        del on_output
        self.removed.append(registry)
        if self.remove_error is not None:
            raise self.remove_error
        self.hosts.pop(registry, None)

    def as_api(self) -> SecretsApi:
        return cast(SecretsApi, self)


def _library_files(library: LibraryService) -> list[Path]:
    return [path for path in _root(library).rglob("*") if path.is_file()]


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


def test_publication_count_and_delete_removes_store_records(tmp_path: Path) -> None:
    """publicationCount считается по текущей библиотеке; удаление чистит записи."""
    data_dir = tmp_path / "data"
    publications = PublicationStore(data_dir)
    launches = LaunchRecordStore(data_dir)
    service, library = _setup(tmp_path, publications=publications, launches=launches)
    service.write_store("corp", oci_document(auth={"method": "anonymous"}), None)
    service.write_store("tars", file_document(), None)
    bound = library.current()
    now = utcnow()
    for store, version, lib in (
        ("corp", "0.1.0", bound.id),
        ("corp", "0.2.0", bound.id),
        ("tars", "1.0.0", bound.id),
        ("corp", "0.3.0", "lib-other"),
    ):
        publications.record(
            Publication(
                library=lib,
                store=store,
                image="opencode",
                version=version,
                title="OpenCode",
                reference=f"nexus.corp.local:8443/sbx/opencode:{version}",
                digest="sha256:" + "a" * 64,
                size=10,
                published_at=now,
                source_hash="b" * 64,
            )
        )
        if store == "corp":
            launches.record(
                LaunchRecord(
                    library=lib,
                    store=store,
                    image="opencode",
                    version=version,
                    reference=f"nexus.corp.local:8443/sbx/opencode:{version}",
                    digest="sha256:" + "a" * 64,
                )
            )

    counts = {item.id: item.publication_count for item in service.list_stores()}
    assert counts == {"corp": 2, "tars": 1}

    service.delete_store("corp")

    remaining = service.list_stores()
    assert [(item.id, item.publication_count) for item in remaining] == [("tars", 1)]
    assert [
        (item.store, item.version) for item in publications.list_records(library_id=bound.id)
    ] == [("tars", "1.0.0")]
    other = publications.list_records(library_id="lib-other")
    assert [(item.store, item.version) for item in other] == [("corp", "0.3.0")]
    assert launches.list_records(library_id=bound.id) == []
    assert [
        (item.store, item.version) for item in launches.list_records(library_id="lib-other")
    ] == [("corp", "0.3.0")]


# --- учётные данные хранилищ (T-3.1.2, FR-REG-02, FR-SEC-09) ----------------


def test_oci_write_with_secret_writes_sbx_and_os_and_keeps_files_clean(
    tmp_path: Path,
) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    scrubber = SecretScrubber()
    service, library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=scrubber,
    )

    created = service.write_store("corp", oci_document(), None, secret=MARKER)

    assert client.set_calls == [
        (
            RegistrySecretSpec(
                registry="nexus.corp.local:8443", username="sbx-deploy", force=False
            ),
            MARKER,
        )
    ]
    assert credentials.data == {registry_password_key("corp"): MARKER}
    assert scrubber.contains_registered(MARKER) is False
    assert "secret" not in created.document_json()
    for path in _library_files(library):
        assert MARKER not in path.read_text(encoding="utf-8", errors="replace"), path
    assert service.list_stores()[0].credential_present is True


def test_oci_update_with_secret_uses_force_and_replaces_key(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    service, library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=SecretScrubber(),
    )
    created = service.write_store("corp", oci_document(), None, secret=MARKER)

    updated = service.write_store(
        "corp", oci_document(title="Обновлённый"), created.hash, secret=NEW_MARKER
    )

    assert updated.model.title == "Обновлённый"
    assert client.set_calls[-1] == (
        RegistrySecretSpec(registry="nexus.corp.local:8443", username="sbx-deploy", force=True),
        NEW_MARKER,
    )
    assert credentials.data == {registry_password_key("corp"): NEW_MARKER}
    history = (_root(library) / ".studio" / "history" / "stores" / "corp.yaml.1").read_text(
        encoding="utf-8"
    )
    assert MARKER not in history and NEW_MARKER not in history


def test_file_write_with_secret_writes_only_os_and_never_calls_sbx(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    provider_calls: list[bool] = []

    def provider() -> SecretsApi | None:
        provider_calls.append(True)
        return client.as_api()

    service, library = _setup(
        tmp_path, credentials=credentials, secrets_provider=provider, scrubber=SecretScrubber()
    )
    document = file_document(auth={"method": "credentials", "username": "deploy"})

    service.write_store("tars", document, None, secret=MARKER)

    assert provider_calls == []
    assert client.set_calls == []
    assert credentials.data == {registry_password_key("tars"): MARKER}
    for path in _library_files(library):
        assert MARKER not in path.read_text(encoding="utf-8", errors="replace"), path
    assert service.list_stores()[0].credential_present is True


def test_switch_to_anonymous_removes_key_and_sbx_secret(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    service, library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=SecretScrubber(),
    )
    created = service.write_store("corp", oci_document(), None, secret=MARKER)
    client.removed.clear()

    updated = service.write_store("corp", oci_document(auth={"method": "anonymous"}), created.hash)

    assert updated.model.auth.method == "anonymous"
    assert client.removed == ["nexus.corp.local:8443"]
    assert credentials.data == {}
    assert (_root(library) / "stores" / "corp.yaml").is_file()
    assert service.list_stores()[0].credential_present is False


def test_new_anonymous_store_does_not_touch_sbx_or_os(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    service, _library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
    )

    service.write_store("corp", oci_document(auth={"method": "anonymous"}), None)

    assert client.set_calls == []
    assert client.removed == []
    assert [call for call in credentials.calls if call[0] != "get"] == []
    assert credentials.data == {}


def test_switch_to_anonymous_sbx_failure_restores_os_key_and_document(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    service, _library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=SecretScrubber(),
    )
    created = service.write_store("corp", oci_document(), None, secret=MARKER)
    client.remove_error = SbxError(
        "sbx.command_failed",
        {"args": ["secret", "rm", "--registry", "nexus.corp.local:8443", "--force"], "exitCode": 1},
        "remove failed",
    )

    error = _caught(
        lambda: service.write_store(
            "corp", oci_document(auth={"method": "anonymous"}), created.hash
        )
    )

    assert error.body.code == "store.credential_failed"
    assert error.body.params == {"reason": "unknown"}
    assert error.body.hints == ["store.hint.credential_failed"]
    assert MARKER not in error.body.model_dump_json()
    assert credentials.data == {registry_password_key("corp"): MARKER}
    assert service.read_store("corp").model.auth.method == "credentials"


def test_delete_oci_cleans_sbx_secret_os_key_and_document(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    service, library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=SecretScrubber(),
    )
    service.write_store("corp", oci_document(), None, secret=MARKER)

    service.delete_store("corp")

    assert client.removed == ["nexus.corp.local:8443"]
    assert credentials.data == {}
    assert not (_root(library) / "stores" / "corp.yaml").exists()
    assert _caught(lambda: service.read_store("corp")).body.code == "store.not_found"


def test_delete_sbx_failure_keeps_document_and_os_key(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    service, library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
    )
    service.write_store("corp", oci_document(), None, secret=MARKER)
    client.remove_error = SbxError(
        "sbx.command_failed",
        {"args": ["secret", "rm", "--registry", "nexus.corp.local:8443", "--force"], "exitCode": 1},
        "remove failed",
    )

    error = _caught(lambda: service.delete_store("corp"))

    assert error.body.code == "store.credential_failed"
    assert MARKER not in error.body.model_dump_json()
    assert credentials.data == {registry_password_key("corp"): MARKER}
    assert (_root(library) / "stores" / "corp.yaml").is_file()
    assert service.read_store("corp").model.kind == "oci"


def test_delete_without_sbx_client_removes_local_connection(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    service, library = _setup(tmp_path, credentials=credentials, secrets_provider=lambda: None)
    service.write_store("corp", oci_document(), None)
    credentials.data[registry_password_key("corp")] = MARKER

    service.delete_store("corp")

    assert credentials.data == {}
    assert not (_root(library) / "stores" / "corp.yaml").exists()


def test_secret_invalid_for_empty_and_anonymous(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    service, library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=SecretScrubber(),
    )
    cases: list[tuple[dict[str, Any], str]] = [
        (oci_document(), ""),
        (oci_document(), "   "),
        (oci_document(auth={"method": "anonymous"}), MARKER),
    ]
    for document, secret in cases:
        error = _caught(
            lambda document=document, secret=secret: service.write_store(
                "corp", document, None, secret=secret
            )
        )
        assert error.body.code == "store.secret_invalid"
        assert error.body.params == {}
        assert MARKER not in error.body.model_dump_json()
    assert client.set_calls == []
    assert credentials.data == {}
    assert not (_root(library) / "stores" / "corp.yaml").exists()
    assert service.list_stores() == []


def test_write_secret_requires_os_store_and_sbx(tmp_path: Path) -> None:
    client = FakeSecrets()
    no_store, library = _setup(tmp_path / "no-store", secrets_provider=lambda: client.as_api())
    error = _caught(lambda: no_store.write_store("corp", oci_document(), None, secret=MARKER))
    assert error.body.code == "store.credential_failed"
    assert error.body.params == {"reason": "os_store_unavailable"}
    assert error.body.hints == ["store.hint.credential_failed"]
    assert MARKER not in error.body.model_dump_json()
    assert client.set_calls == []
    assert not (_root(library) / "stores" / "corp.yaml").exists()

    unavailable = FakeCredentials(available=False)
    unavailable_service, unavailable_library = _setup(
        tmp_path / "unavailable", credentials=unavailable, secrets_provider=lambda: client.as_api()
    )
    error2 = _caught(
        lambda: unavailable_service.write_store("corp", oci_document(), None, secret=MARKER)
    )
    assert error2.body.code == "store.credential_failed"
    assert error2.body.params == {"reason": "os_store_unavailable"}
    assert client.set_calls == []
    assert unavailable.data == {}
    assert not (_root(unavailable_library) / "stores" / "corp.yaml").exists()

    credentials = FakeCredentials()
    no_sbx, no_sbx_library = _setup(
        tmp_path / "no-sbx", credentials=credentials, secrets_provider=lambda: None
    )
    error3 = _caught(lambda: no_sbx.write_store("corp", oci_document(), None, secret=MARKER))
    assert error3.body.code == "store.credential_failed"
    assert error3.body.params == {"reason": "sbx_unavailable"}
    assert credentials.data == {}
    assert not (_root(no_sbx_library) / "stores" / "corp.yaml").exists()

    file_no_store, file_library = _setup(tmp_path / "file-no-store")
    file_doc = file_document(auth={"method": "credentials", "username": "deploy"})
    error4 = _caught(lambda: file_no_store.write_store("tars", file_doc, None, secret=MARKER))
    assert error4.body.code == "store.credential_failed"
    assert error4.body.params == {"reason": "os_store_unavailable"}
    assert not (_root(file_library) / "stores" / "tars.yaml").exists()


def test_sbx_failure_returns_safe_error_and_changes_nothing(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    scrubber = SecretScrubber()
    client.set_error = SbxError(
        "sbx.command_failed",
        {
            "args": ["secret", "set", "--registry", "nexus.corp.local:8443", "--password-stdin"],
            "exitCode": 1,
        },
        f"failed with {MARKER}",
        raw=f"error: {MARKER}",
    )
    service, library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=scrubber,
    )

    error = _caught(lambda: service.write_store("corp", oci_document(), None, secret=MARKER))

    assert error.body.code == "store.credential_failed"
    assert error.body.params == {"reason": "unknown"}
    assert error.body.hints == ["store.hint.credential_failed"]
    assert error.body.output == ""
    assert MARKER not in error.body.model_dump_json()
    assert credentials.data == {}
    assert not (_root(library) / "stores" / "corp.yaml").exists()
    assert scrubber.contains_registered(MARKER) is False


def test_os_failure_after_sbx_rolls_back_new_sbx_secret(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    credentials.fail_set = True
    client = FakeSecrets()
    service, library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=SecretScrubber(),
    )

    error = _caught(lambda: service.write_store("corp", oci_document(), None, secret=MARKER))

    assert error.body.code == "store.credential_failed"
    assert len(client.set_calls) == 1
    assert client.removed == ["nexus.corp.local:8443"]
    assert credentials.data == {}
    assert not (_root(library) / "stores" / "corp.yaml").exists()


def test_os_failure_on_update_restores_previous_sbx_secret(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    service, _library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=SecretScrubber(),
    )
    created = service.write_store("corp", oci_document(), None, secret=MARKER)
    credentials.fail_set = True

    error = _caught(
        lambda: service.write_store("corp", oci_document(), created.hash, secret=NEW_MARKER)
    )

    assert error.body.code == "store.credential_failed"
    assert client.set_calls[-1] == (
        RegistrySecretSpec(registry="nexus.corp.local:8443", username="sbx-deploy", force=True),
        MARKER,
    )
    assert credentials.data == {registry_password_key("corp"): MARKER}


def test_document_write_failure_rolls_back_credentials(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    scrubber = SecretScrubber()
    service, library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=scrubber,
    )
    bound = library.current()

    def fail_write(kind: str, name: str, data: dict[str, Any], base_hash: str | None) -> Any:
        del kind, data, base_hash
        raise CodeError(
            ErrorBody(code="library.file_changed", params={"file": f"stores/{name}.yaml"})
        )

    monkeypatch.setattr(bound, "write_document", fail_write)

    error = _caught(lambda: service.write_store("corp", oci_document(), None, secret=MARKER))

    assert error.body.code == "library.file_changed"
    assert len(client.set_calls) == 1
    assert client.removed == ["nexus.corp.local:8443"]
    assert credentials.data == {}
    assert not (_root(library) / "stores" / "corp.yaml").exists()
    assert scrubber.contains_registered(MARKER) is False


def test_stale_base_hash_is_checked_before_credentials(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    service, _library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=SecretScrubber(),
    )
    created = service.write_store("corp", oci_document(), None)
    updated = service.write_store("corp", oci_document(title="Правка"), created.hash)
    client.set_calls.clear()

    error = _caught(
        lambda: service.write_store("corp", oci_document(), created.hash, secret=MARKER)
    )

    assert error.body.code == "library.file_changed"
    assert error.body.params == {"file": "stores/corp.yaml"}
    assert client.set_calls == []
    assert credentials.data == {}
    assert service.read_store("corp").hash == updated.hash
    assert service.read_store("corp").model.title == "Правка"


def test_credential_present_default_and_port_override(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    service, _library = _setup(tmp_path, credentials=credentials)
    service.write_store("corp", oci_document(), None)
    service.write_store("tars", file_document(), None)
    by_id = {item.id: item for item in service.list_stores()}
    assert by_id["corp"].credential_present is False
    assert by_id["tars"].credential_present is False

    credentials.data[registry_password_key("corp")] = MARKER
    assert {item.id: item for item in service.list_stores()}["corp"].credential_present is True

    credentials.fail_get = True
    assert {item.id: item for item in service.list_stores()}["corp"].credential_present is None
    credentials.fail_get = False

    credentials.available_flag = False
    assert {item.id: item for item in service.list_stores()}["corp"].credential_present is None

    seen: list[Store] = []

    def present(store: Store) -> bool | None:
        seen.append(store)
        return True

    port_service, _library = _setup(
        tmp_path / "port", credentials=credentials, credential_present=present
    )
    port_service.write_store("corp", oci_document(), None)
    assert port_service.list_stores()[0].credential_present is True
    assert [store.title for store in seen] == ["Corp Nexus"]


@pytest.mark.parametrize("second_username", ["sbx-deploy", "sbx-other"])
def test_two_oci_stores_with_same_host_save(tmp_path: Path, second_username: str) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    service, _library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=SecretScrubber(),
    )

    service.write_store("alpha", oci_document(title="Alpha"), None, secret=MARKER)
    service.write_store(
        "beta",
        oci_document(
            title="Beta",
            auth={"method": "credentials", "username": second_username},
        ),
        None,
        secret=NEW_MARKER,
    )

    assert len(client.set_calls) == 2
    assert client.set_calls[1][0] == RegistrySecretSpec(
        registry="nexus.corp.local:8443",
        username=second_username,
        force=True,
    )
    assert credentials.data == {
        registry_password_key("alpha"): MARKER,
        registry_password_key("beta"): NEW_MARKER,
    }
    assert client.hosts["nexus.corp.local:8443"] == (second_username, NEW_MARKER)
    assert {item.id for item in service.list_stores()} == {"alpha", "beta"}


def test_second_store_os_failure_restores_first_store_sbx_secret(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    service, _library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=SecretScrubber(),
    )
    service.write_store("alpha", oci_document(title="Alpha"), None, secret=MARKER)
    credentials.fail_set = True

    error = _caught(
        lambda: service.write_store(
            "beta",
            oci_document(
                title="Beta",
                auth={"method": "credentials", "username": "sbx-other"},
            ),
            None,
            secret=NEW_MARKER,
        )
    )

    assert error.body.code == "store.credential_failed"
    assert error.body.params == {"reason": "unknown"}
    assert client.hosts["nexus.corp.local:8443"] == ("sbx-deploy", MARKER)
    assert credentials.data == {registry_password_key("alpha"): MARKER}
    assert [item.id for item in service.list_stores()] == ["alpha"]


def test_delete_shared_host_store_restores_other_sbx_secret(tmp_path: Path) -> None:
    credentials = FakeCredentials()
    client = FakeSecrets()
    service, _library = _setup(
        tmp_path,
        credentials=credentials,
        secrets_provider=lambda: client.as_api(),
        scrubber=SecretScrubber(),
    )
    service.write_store("alpha", oci_document(title="Alpha"), None, secret=MARKER)
    service.write_store(
        "beta",
        oci_document(title="Beta", auth={"method": "credentials", "username": "sbx-other"}),
        None,
        secret=NEW_MARKER,
    )

    service.delete_store("beta")

    assert client.hosts["nexus.corp.local:8443"] == ("sbx-deploy", MARKER)
    assert credentials.data == {registry_password_key("alpha"): MARKER}
    assert [item.id for item in service.list_stores()] == ["alpha"]


def test_credential_failure_reason_classifies_os_errors(tmp_path: Path) -> None:
    unavailable_credentials = FakeCredentials(available=False)
    unavailable_client = FakeSecrets()
    unavailable_service, _library = _setup(
        tmp_path / "unavailable",
        credentials=unavailable_credentials,
        secrets_provider=lambda: unavailable_client.as_api(),
    )
    unavailable = _caught(
        lambda: unavailable_service.write_store("corp", oci_document(), None, secret=MARKER)
    )
    assert unavailable.body.code == "store.credential_failed"
    assert unavailable.body.params == {"reason": "os_store_unavailable"}

    denied_credentials = FakeCredentials()
    denied_credentials.set_error = PermissionError("access is denied")
    denied_client = FakeSecrets()
    denied_service, _library = _setup(
        tmp_path / "denied",
        credentials=denied_credentials,
        secrets_provider=lambda: denied_client.as_api(),
    )
    denied = _caught(
        lambda: denied_service.write_store("corp", oci_document(), None, secret=MARKER)
    )
    assert denied.body.code == "store.credential_failed"
    assert denied.body.params == {"reason": "access_denied"}
    assert denied_client.hosts == {}

    unknown_credentials = FakeCredentials()
    unknown_credentials.fail_set = True
    unknown_client = FakeSecrets()
    unknown_service, _library = _setup(
        tmp_path / "unknown",
        credentials=unknown_credentials,
        secrets_provider=lambda: unknown_client.as_api(),
    )
    unknown = _caught(
        lambda: unknown_service.write_store("corp", oci_document(), None, secret=MARKER)
    )
    assert unknown.body.code == "store.credential_failed"
    assert unknown.body.params == {"reason": "unknown"}


def test_credential_failure_reason_accepts_keyring_code_error() -> None:
    denied = CodeError(
        ErrorBody(
            code="credentials.store_failed",
            params={"op": "set", "reason": "PermissionError"},
            technical="credential store set failed: PermissionError",
        )
    )
    assert credential_failure_reason("os", denied) == "access_denied"
    generic = CodeError(
        ErrorBody(
            code="credentials.store_failed",
            params={"op": "get", "reason": "KeyringError"},
            technical="credential store get failed: KeyringError",
        )
    )
    assert credential_failure_reason("os", generic) == "unknown"
