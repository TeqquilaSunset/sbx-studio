"""Разрешение реестрового выпуска для запуска профиля (T-3.1.9, FR-REG-08)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from sbx_studio.library.service import Library, LibraryService
from sbx_studio.platform.credentials import registry_password_key
from sbx_studio.registry.launches import LaunchRecord, LaunchRecordStore
from sbx_studio.registry.oci import ReleaseInfo
from sbx_studio.registry.oci_passport import ReleasePassport
from sbx_studio.registry.publications import Publication, PublicationStore
from sbx_studio.registry.resolution import (
    DefaultRegistryReleaseResolver,
    RegistryReleaseState,
)
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore
from unit.profiles.fakes import FakeCredentials

MARKER = "registry-launch-MARKER-1234567890abcdef"


def _library(tmp_path: Path) -> LibraryService:
    settings = SettingsStore(tmp_path / "library-settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib", "Test library")
    return library


def _write_store(
    bound: Library,
    name: str = "corp",
    *,
    kind: str = "oci",
    anonymous: bool = False,
    endpoint: str = "nexus.corp.local:8443",
    namespace: str = "sbx",
    path_prefix: str | None = None,
    ca: str | None = None,
    title: str = "Corp Nexus",
) -> None:
    document: dict[str, Any] = {
        "schema": 1,
        "title": title,
        "kind": kind,
        "endpoint": endpoint,
        "namespace": namespace,
        "auth": (
            {"method": "anonymous"}
            if anonymous
            else {"method": "credentials", "username": "deploy"}
        ),
    }
    if path_prefix is not None:
        document["pathPrefix"] = path_prefix
    if ca is not None:
        document["ca"] = ca
    if kind == "file":
        document["file"] = {"type": "nexus-raw", "repository": "sbx-raw"}
    bound.write_document("store", name, document, None)


def _publication(
    bound: Library,
    *,
    store: str = "corp",
    image: str = "opencode",
    version: str = "0.1.0",
    digest: str | None = "sha256:abc",
    reference: str = "nexus.corp.local:8443/sbx/opencode:0.1.0",
) -> Publication:
    return Publication(
        library=bound.id,
        store=store,
        image=image,
        version=version,
        title="OpenCode",
        reference=reference,
        digest=digest,
        size=1024,
        published_at=utcnow(),
        source_hash="source-hash",
    )


class _Client:
    """Клиент хранилища-заглушка: digest, каталог, задержка и закрытие."""

    def __init__(
        self,
        *,
        digest: str | None = "sha256:abc",
        digest_error: BaseException | None = None,
        digest_delay: float = 0.0,
        releases: list[ReleaseInfo] | None = None,
        catalog_error: BaseException | None = None,
    ) -> None:
        self.digest = digest
        self.digest_error = digest_error
        self.digest_delay = digest_delay
        self.releases = list(releases or [])
        self.catalog_error = catalog_error
        self.digest_calls: list[tuple[str, str]] = []
        self.release_calls = 0
        self.closed = False

    async def get_manifest_digest(
        self, image: str, version: str, *, namespace: str | None = None
    ) -> str | None:
        del namespace
        self.digest_calls.append((image, version))
        if self.digest_delay > 0:
            await asyncio.sleep(self.digest_delay)
        if self.digest_error is not None:
            raise self.digest_error
        return self.digest

    async def list_releases(
        self, namespace: str | None = None, *, is_cancelled: Any = None
    ) -> list[ReleaseInfo]:
        del namespace, is_cancelled
        self.release_calls += 1
        if self.catalog_error is not None:
            raise self.catalog_error
        return list(self.releases)

    async def aclose(self) -> None:
        self.closed = True


class _Factory:
    """Фабрика клиента для резолвера: запоминает переданные пароль и CA."""

    def __init__(self, client: _Client) -> None:
        self.client = client
        self.calls: list[tuple[Any, str | None, Path | None]] = []

    def __call__(self, store: Any, password: str | None, ca_file: Path | None) -> _Client:
        self.calls.append((store, password, ca_file))
        return self.client


def _resolver(
    tmp_path: Path,
    *,
    publications: PublicationStore | None = None,
    launches: LaunchRecordStore | None = None,
    credentials: FakeCredentials | None = None,
    client: _Client | None = None,
    factory_client: _Client | None = None,
    **kwargs: Any,
) -> tuple[DefaultRegistryReleaseResolver, _Factory, PublicationStore, LaunchRecordStore]:
    data_dir = tmp_path / "data"
    pubs = publications if publications is not None else PublicationStore(data_dir)
    launch_store = launches if launches is not None else LaunchRecordStore(data_dir)
    factory = _Factory(factory_client if factory_client is not None else (client or _Client()))
    resolver = DefaultRegistryReleaseResolver(
        publications=pubs,
        launches=launch_store,
        credentials=credentials.as_store() if credentials is not None else None,
        scrubber=SecretScrubber(),
        client_factory=factory,
        **kwargs,
    )
    return resolver, factory, pubs, launch_store


def _release_info(
    *,
    image: str = "opencode",
    version: str = "0.1.0",
    digest: str = "sha256:abc",
    repository: str = "sbx/opencode",
    tag: str = "0.1.0",
) -> ReleaseInfo:
    return ReleaseInfo(
        image=image,
        version=version,
        title="OpenCode",
        tag=tag,
        digest=digest,
        repository=repository,
        size=1024,
        passport=ReleasePassport(image=image, version=version, title="OpenCode"),
    )


async def test_publication_release_ready_anonymous_reference_without_scheme(
    tmp_path: Path,
) -> None:
    library = _library(tmp_path)
    bound = library.current()
    _write_store(
        bound,
        anonymous=True,
        endpoint="nexus.corp.local:8443",
        path_prefix="/repository/sbx-templates",
    )
    data_dir = tmp_path / "data"
    publications = PublicationStore(data_dir)
    publications.record(_publication(bound, digest="sha256:abc"))
    credentials = FakeCredentials()
    client = _Client(digest="sha256:abc")
    resolver, factory, _pubs, _launches = _resolver(
        tmp_path,
        publications=publications,
        credentials=credentials,
        client=client,
    )

    resolution = await resolver.resolve(bound, "opencode", "0.1.0")

    assert resolution is not None
    assert resolution.state is RegistryReleaseState.READY
    assert resolution.store == "corp"
    assert resolution.store_title == "Corp Nexus"
    assert resolution.reference == (
        "nexus.corp.local:8443/repository/sbx-templates/sbx/opencode:0.1.0"
    )
    assert resolution.digest == "sha256:abc"
    assert resolution.source == "publication"
    assert resolution.registry_available is True
    assert resolution.cache is False
    assert factory.calls[0][1] is None
    assert credentials.calls == []
    assert client.digest_calls == [("opencode", "0.1.0")]
    assert client.closed is True


async def test_credentials_password_registered_and_ca_file_passed(tmp_path: Path) -> None:
    library = _library(tmp_path)
    bound = library.current()
    _write_store(bound, anonymous=False, ca="corp-ca")
    certs_dir = bound.root / "certs"
    certs_dir.mkdir(parents=True, exist_ok=True)
    ca_path = certs_dir / "corp-ca.pem"
    ca_path.write_text("-----BEGIN CERTIFICATE-----\n", encoding="utf-8")
    data_dir = tmp_path / "data"
    publications = PublicationStore(data_dir)
    publications.record(_publication(bound))
    credentials = FakeCredentials()
    credentials.data[registry_password_key("corp")] = MARKER
    client = _Client()
    resolver, factory, _pubs, _launches = _resolver(
        tmp_path,
        publications=publications,
        credentials=credentials,
        client=client,
    )
    registered: list[str] = []

    resolution = await resolver.resolve(
        bound, "opencode", "0.1.0", register_secret=registered.append
    )

    assert resolution is not None and resolution.state is RegistryReleaseState.READY
    assert factory.calls[0][1] == MARKER
    assert factory.calls[0][2] == ca_path
    assert registered == [MARKER]
    assert ("get", registry_password_key("corp")) in credentials.calls


async def test_digest_mismatch_returns_mismatch_without_record(tmp_path: Path) -> None:
    library = _library(tmp_path)
    bound = library.current()
    _write_store(bound, anonymous=True)
    data_dir = tmp_path / "data"
    publications = PublicationStore(data_dir)
    publications.record(_publication(bound, digest="sha256:old"))
    client = _Client(digest="sha256:new")
    resolver, factory, _pubs, launches = _resolver(
        tmp_path,
        publications=publications,
        client=client,
    )

    resolution = await resolver.resolve(bound, "opencode", "0.1.0")

    assert resolution is not None
    assert resolution.state is RegistryReleaseState.MISMATCH
    assert resolution.expected_digest == "sha256:old"
    assert resolution.actual_digest == "sha256:new"
    assert resolution.digest == "sha256:new"
    assert resolution.reference == "nexus.corp.local:8443/sbx/opencode:0.1.0"
    assert launches.list_records(library_id=bound.id) == []
    assert factory.calls


async def test_unreachable_registry_returns_cache_from_publication(tmp_path: Path) -> None:
    library = _library(tmp_path)
    bound = library.current()
    _write_store(bound, anonymous=True)
    data_dir = tmp_path / "data"
    publications = PublicationStore(data_dir)
    publications.record(_publication(bound, digest="sha256:abc"))
    client = _Client(
        digest_error=CodeError(
            ErrorBody(code="store.unreachable", params={"operation": "manifest head"})
        )
    )
    resolver, _factory, _pubs, _launches = _resolver(
        tmp_path,
        publications=publications,
        client=client,
    )

    resolution = await resolver.resolve(bound, "opencode", "0.1.0")

    assert resolution is not None
    assert resolution.state is RegistryReleaseState.CACHE
    assert resolution.cache is True
    assert resolution.registry_available is False
    assert resolution.reason == "store.unreachable"
    assert resolution.digest == "sha256:abc"
    assert resolution.expected_digest == "sha256:abc"
    assert resolution.reference == "nexus.corp.local:8443/sbx/opencode:0.1.0"
    assert client.closed is True


async def test_probe_timeout_returns_cache(tmp_path: Path) -> None:
    library = _library(tmp_path)
    bound = library.current()
    _write_store(bound, anonymous=True)
    data_dir = tmp_path / "data"
    publications = PublicationStore(data_dir)
    publications.record(_publication(bound))
    client = _Client(digest_delay=0.2)
    resolver, _factory, _pubs, _launches = _resolver(
        tmp_path,
        publications=publications,
        client=client,
        probe_timeout=0.01,
    )

    resolution = await resolver.resolve(bound, "opencode", "0.1.0")

    assert resolution is not None
    assert resolution.state is RegistryReleaseState.CACHE
    assert resolution.reason == "timeout"


async def test_catalog_discovery_saves_launch_record_for_offline_repeat(
    tmp_path: Path,
) -> None:
    library = _library(tmp_path)
    bound = library.current()
    _write_store(bound, anonymous=True)
    data_dir = tmp_path / "data"
    publications = PublicationStore(data_dir)
    launches = LaunchRecordStore(data_dir)
    client = _Client(digest="sha256:abc", releases=[_release_info()])
    resolver, _factory, _pubs, _launches = _resolver(
        tmp_path,
        publications=publications,
        launches=launches,
        client=client,
    )

    first = await resolver.resolve(bound, "opencode", "0.1.0")

    assert first is not None
    assert first.state is RegistryReleaseState.READY
    assert first.source == "catalog"
    assert first.reference == "nexus.corp.local:8443/sbx/opencode:0.1.0"
    assert first.digest == "sha256:abc"
    records = launches.list_records(image="opencode", version="0.1.0", library_id=bound.id)
    assert records == [
        LaunchRecord(
            library=bound.id,
            store="corp",
            image="opencode",
            version="0.1.0",
            reference="nexus.corp.local:8443/sbx/opencode:0.1.0",
            digest="sha256:abc",
        )
    ]
    assert launches.path.is_file()
    payload = json.loads(launches.path.read_text(encoding="utf-8"))
    assert payload["schema"] == 1
    assert payload["launches"][0] == {
        "library": bound.id,
        "store": "corp",
        "image": "opencode",
        "version": "0.1.0",
        "reference": "nexus.corp.local:8443/sbx/opencode:0.1.0",
        "digest": "sha256:abc",
    }

    offline_client = _Client(digest_error=CodeError(ErrorBody(code="store.unreachable", params={})))
    offline_resolver, _factory2, _pubs2, _launches2 = _resolver(
        tmp_path,
        publications=publications,
        launches=launches,
        client=offline_client,
    )
    second = await offline_resolver.resolve(bound, "opencode", "0.1.0")

    assert second is not None
    assert second.state is RegistryReleaseState.CACHE
    assert second.source == "launch"
    assert second.reason == "store.unreachable"
    assert second.digest == "sha256:abc"
    assert second.reference == "nexus.corp.local:8443/sbx/opencode:0.1.0"
    assert offline_client.release_calls == 0


async def test_catalog_release_digest_mismatch_returns_mismatch(tmp_path: Path) -> None:
    library = _library(tmp_path)
    bound = library.current()
    _write_store(bound, anonymous=True)
    data_dir = tmp_path / "data"
    launches = LaunchRecordStore(data_dir)
    client = _Client(
        digest="sha256:new",
        releases=[_release_info(digest="sha256:old")],
    )
    resolver, _factory, _pubs, _launches = _resolver(
        tmp_path,
        publications=PublicationStore(data_dir),
        launches=launches,
        client=client,
    )

    resolution = await resolver.resolve(bound, "opencode", "0.1.0")

    assert resolution is not None
    assert resolution.state is RegistryReleaseState.MISMATCH
    assert resolution.expected_digest == "sha256:old"
    assert resolution.actual_digest == "sha256:new"
    assert launches.list_records(library_id=bound.id) == []


async def test_no_release_file_store_and_deleted_or_foreign_records_return_none(
    tmp_path: Path,
) -> None:
    library = _library(tmp_path)
    bound = library.current()
    _write_store(bound, anonymous=True, kind="file", endpoint="https://files.example.test")
    data_dir = tmp_path / "data"
    launches = LaunchRecordStore(data_dir)
    launches.record(
        LaunchRecord(
            library=bound.id,
            store="corp",
            image="opencode",
            version="0.1.0",
            reference="nexus.corp.local:8443/sbx/opencode:0.1.0",
            digest="sha256:abc",
        )
    )
    client = _Client()
    resolver, factory, _pubs, _launches = _resolver(
        tmp_path,
        publications=PublicationStore(data_dir),
        launches=launches,
        client=client,
    )

    assert await resolver.resolve(bound, "opencode", "0.1.0") is None
    assert factory.calls == []

    bound.delete_document("store", "corp")
    _write_store(bound, anonymous=True)
    launches.record(
        LaunchRecord(
            library="other-library",
            store="corp",
            image="opencode",
            version="0.9.0",
            reference="nexus.corp.local:8443/sbx/opencode:0.9.0",
            digest="sha256:abc",
        )
    )
    resolver2, factory2, _pubs2, _launches2 = _resolver(
        tmp_path,
        publications=PublicationStore(data_dir),
        launches=launches,
        client=_Client(releases=[]),
    )
    assert await resolver2.resolve(bound, "opencode", "0.9.0") is None
    assert factory2.calls


def test_launch_record_store_replace_remove_and_corrupt(tmp_path: Path) -> None:
    store = LaunchRecordStore(tmp_path)
    first = LaunchRecord(
        library="lib",
        store="corp",
        image="opencode",
        version="0.1.0",
        reference="nexus.corp.local:8443/sbx/opencode:0.1.0",
        digest="sha256:old",
    )
    store.record(first)
    store.record(first.model_copy(update={"digest": "sha256:new"}))
    assert [item.digest for item in store.list_records(library_id="lib")] == ["sha256:new"]
    assert store.remove_store("corp", library_id="lib") == 1
    assert store.list_records(library_id="lib") == []
    store.path.parent.mkdir(parents=True, exist_ok=True)
    store.path.write_text("{broken", encoding="utf-8")
    with pytest.raises(CodeError) as caught:
        store.list_records(library_id="lib")
    assert caught.value.body.code == "store.storage_corrupt"
    assert caught.value.body.params == {"file": "launches.json", "kind": "launches"}
    assert caught.value.body.hints == ["store.hint.storage_corrupt"]
    backups = list(store.path.parent.glob("launches.json.corrupt-*"))
    assert len(backups) == 1
    assert backups[0].read_text(encoding="utf-8") == "{broken"

    launch = LaunchRecord(
        library="lib",
        store="corp",
        image="opencode",
        version="0.1.0",
        reference="nexus.corp.local:8443/sbx/opencode:0.1.0",
        digest="sha256:restored",
    )
    store.path.write_text(
        json.dumps({"schema": 1, "launches": [launch.model_dump(mode="json", by_alias=True)]}),
        encoding="utf-8",
    )
    assert store.list_records(library_id="lib") == [launch]
