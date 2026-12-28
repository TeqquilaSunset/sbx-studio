"""Контракт чтения паспорта до импорта и «использовать без загрузки» (T-3.13.89)."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import APIRouter
from fastapi.testclient import TestClient
from unit.distribution.fakes import make_engine, make_library
from unit.profiles.fakes import FakeCredentials
from unit.registry.helpers import FakeRegistry, make_image

from sbx_studio.api.app import create_app
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.app.stores_part import build_stores_part
from sbx_studio.registry.launches import LaunchRecordStore
from sbx_studio.registry.oci import OciRegistryClient
from sbx_studio.registry.oci_passport import ReleasePassport, passport_to_labels
from sbx_studio.registry.release import manifest_json_for_passport
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


def _passport(image: str = "demo", version: str = "1.0.0", **extra: Any) -> ReleasePassport:
    data: dict[str, Any] = {
        "schema": 1,
        "image": image,
        "version": version,
        "title": "Demo release",
        "agent_kind": "opencode",
        "agent_release": "1.2.3",
        "server_port": 8080,
        "network_allow": ["*.example.test:443", "models.test:8443"],
        "env": ["DEMO_TOKEN"],
        "provider": None,
        "certificates": ["corp-ca"],
        "sbx_version": "v0.56.0",
        "library_schema": 1,
        "created_at": "2026-12-18T10:00:00.000Z",
        "size": 1200,
        "sha256": "b" * 64,
    }
    data.update(extra)
    return ReleasePassport.model_validate(data)


class Harness:
    """Каркас API хранилищ с фабрикой клиента на MockTransport."""

    def __init__(
        self, tmp_path: Path, factory: Callable[[Any, str | None, Path | None], Any]
    ) -> None:
        data_dir = tmp_path / "data"
        self.library = make_library(tmp_path)
        self.engine = make_engine(tmp_path)
        self.launches = LaunchRecordStore(data_dir)
        self.scrubber = SecretScrubber()
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=data_dir, demo=False, port=PORT),
            settings=SettingsStore(data_dir / "settings.json"),
            auth=AuthService(BOOTSTRAP, scrubber=self.scrubber),
            scrubber=self.scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=data_dir / "webui",
        )
        credentials = FakeCredentials()
        part = build_stores_part(
            self.library,
            engine=self.engine,
            data_dir=data_dir,
            launches=self.launches,
            credentials=credentials.as_store(),
            client_provider=lambda: None,
            scrubber=self.scrubber,
            store_client_factory=factory,
            demo=False,
        )
        versioned = APIRouter()
        versioned.include_router(part.router, prefix=PREFIX)
        self._client = TestClient(
            create_app(self.state, extra_routers=[versioned]),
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

    def put_store(self, store_id: str, document: dict[str, Any]) -> None:
        response = self.http.put(
            f"{PREFIX}/stores/{store_id}",
            json={"document": document},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 200, response.text


def _oci_document() -> dict[str, Any]:
    return {
        "schema": 1,
        "title": "Corp registry",
        "kind": "oci",
        "endpoint": "registry.example.test",
        "namespace": "sbx",
        "auth": {"method": "anonymous"},
    }


def _file_document() -> dict[str, Any]:
    return {
        "schema": 1,
        "title": "Files",
        "kind": "file",
        "endpoint": "https://files.example.test",
        "namespace": "team",
        "auth": {"method": "anonymous"},
        "file": {"type": "nexus-raw", "repository": "templates"},
    }


def _oci_factory(registry: FakeRegistry, scrubber: SecretScrubber) -> Callable[..., Any]:
    def factory(_store: Any, _password: str | None, _ca: Path | None) -> Any:
        client = httpx.AsyncClient(transport=httpx.MockTransport(registry.handler))
        return OciRegistryClient(
            endpoint="registry.example.test",
            namespace="sbx",
            client=client,
            scrubber=scrubber,
        )

    return factory


def test_oci_passport_is_read_without_layer_download(tmp_path: Path) -> None:
    registry = FakeRegistry(namespace="sbx")
    passport = _passport()
    synthetic = make_image(labels=passport_to_labels(passport))
    digest = registry.seed_image("demo", "1.0.0", synthetic)
    scrubber = SecretScrubber()
    with Harness(tmp_path, _oci_factory(registry, scrubber)) as h:
        h.put_store("corp", _oci_document())

        response = h.http.get(
            f"{PREFIX}/stores/corp/catalog/passport",
            params={"image": "demo", "version": "1.0.0"},
        )

        assert response.status_code == 200, response.text
        body = response.json()
        assert body["store"] == "corp"
        assert body["storeTitle"] == "Corp registry"
        assert body["reference"] == "registry.example.test/sbx/demo:1.0.0"
        assert body["digest"] == digest
        assert body["passport"]["image"] == "demo"
        assert body["passport"]["version"] == "1.0.0"
        assert body["passport"]["agentKind"] == "opencode"
        assert body["passport"]["serverPort"] == 8080
        assert body["passport"]["networkAllow"] == ["*.example.test:443", "models.test:8443"]
        requested = [str(request.url) for request in registry.requests]
        for layer_digest in synthetic.layer_digests:
            assert not any(layer_digest in url for url in requested)
        assert any(f"/blobs/{synthetic.config_digest}" in url for url in requested)


def test_use_without_download_creates_image_and_launch_record(tmp_path: Path) -> None:
    registry = FakeRegistry(namespace="sbx")
    passport = _passport()
    synthetic = make_image(labels=passport_to_labels(passport))
    digest = registry.seed_image("demo", "1.0.0", synthetic)
    scrubber = SecretScrubber()
    with Harness(tmp_path, _oci_factory(registry, scrubber)) as h:
        h.put_store("corp", _oci_document())

        response = h.http.post(
            f"{PREFIX}/stores/corp/use",
            json={"image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 200, response.text
        body = response.json()
        assert body["store"] == "corp"
        assert body["image"] == "demo"
        assert body["version"] == "1.0.0"
        assert body["reference"] == "registry.example.test/sbx/demo:1.0.0"
        assert body["digest"] == digest
        assert body["created"] is True
        assert body["updated"] is False
        image = h.library.current().read_document("image", "demo").model
        assert image.title == "Demo release"
        assert image.version == "1.0.0"
        assert image.agent.kind == "opencode"
        assert image.agent.release == "1.2.3"
        assert image.server.port == 8080
        assert image.network.allow == ["*.example.test:443", "models.test:8443"]
        records = h.launches.list_records(
            image="demo", version="1.0.0", library_id=h.library.current().id
        )
        assert len(records) == 1
        assert records[0].store == "corp"
        assert records[0].reference == "registry.example.test/sbx/demo:1.0.0"
        assert records[0].digest == digest

        repeated = h.http.post(
            f"{PREFIX}/stores/corp/use",
            json={"image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )
        assert repeated.status_code == 409
        assert repeated.json()["error"]["code"] == "image.already_exists"
        assert repeated.json()["error"]["params"] == {"name": "demo"}

        replaced = h.http.post(
            f"{PREFIX}/stores/corp/use",
            json={"image": "demo", "version": "1.0.0", "replace": True},
            headers=STATE_HEADER_ONLY,
        )
        assert replaced.status_code == 200, replaced.text
        assert replaced.json()["created"] is False
        assert replaced.json()["updated"] is True


def test_use_without_download_reports_launch_record_warning(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    registry = FakeRegistry(namespace="sbx")
    passport = _passport()
    synthetic = make_image(labels=passport_to_labels(passport))
    registry.seed_image("demo", "1.0.0", synthetic)
    scrubber = SecretScrubber()
    with Harness(tmp_path, _oci_factory(registry, scrubber)) as h:
        h.put_store("corp", _oci_document())

        def failing_record(record: object) -> None:
            raise OSError("disk full")

        monkeypatch.setattr(h.launches, "record", failing_record)
        response = h.http.post(
            f"{PREFIX}/stores/corp/use",
            json={"image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 200, response.text
        body = response.json()
        assert body["created"] is True
        assert [item["code"] for item in body["warnings"]] == ["registry.launch_record_failed"]
        assert body["warnings"][0]["params"] == {
            "image": "demo",
            "version": "1.0.0",
            "store": "corp",
        }
        image = h.library.current().read_document("image", "demo").model
        assert image.title == "Demo release"


def test_oci_passport_errors_for_missing_release_and_missing_labels(tmp_path: Path) -> None:
    registry = FakeRegistry(namespace="sbx")
    plain = make_image(labels={})
    registry.seed_image("plain", "1.0.0", plain)
    scrubber = SecretScrubber()
    with Harness(tmp_path, _oci_factory(registry, scrubber)) as h:
        h.put_store("corp", _oci_document())

        missing = h.http.get(
            f"{PREFIX}/stores/corp/catalog/passport",
            params={"image": "ghost", "version": "1.0.0"},
        )
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "store.release_not_found"

        no_labels = h.http.get(
            f"{PREFIX}/stores/corp/catalog/passport",
            params={"image": "plain", "version": "1.0.0"},
        )
        assert no_labels.status_code == 404
        error = no_labels.json()["error"]
        assert error["code"] == "store.passport_unavailable"
        assert error["params"]["reason"] == "missing"


def _file_handler(
    manifest: dict[str, Any], *, index_entry: dict[str, Any] | None = None
) -> tuple[Callable[[httpx.Request], httpx.Response], list[str]]:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(f"{request.method} {request.url}")
        if request.method == "GET" and request.url.path.endswith("/index.json"):
            entry = index_entry or {
                "image": "dotnet10",
                "version": "1.0.0",
                "size": 64,
                "sha256": "c" * 64,
                "createdAt": "2026-12-18T10:00:00.000Z",
                "title": "Dotnet 10",
            }
            return httpx.Response(200, json={"schema": 1, "releases": [entry]})
        if request.method == "GET" and request.url.path.endswith("/manifest.json"):
            return httpx.Response(200, json=manifest)
        return httpx.Response(404)

    return handler, seen


def _file_factory(
    handler: Callable[[httpx.Request], httpx.Response],
) -> Callable[..., Any]:
    def factory(store: Any, _password: str | None, _ca: Path | None) -> Any:
        from sbx_studio.registry.files import FileStoreClient

        return FileStoreClient(
            store,
            client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
        )

    return factory


def test_file_passport_is_read_from_manifest_without_tar_download(tmp_path: Path) -> None:
    passport = _passport("dotnet10", "1.0.0")
    manifest = manifest_json_for_passport(passport)
    handler, seen = _file_handler(manifest)
    with Harness(tmp_path, _file_factory(handler)) as h:
        h.put_store("files", _file_document())

        response = h.http.get(
            f"{PREFIX}/stores/files/catalog/passport",
            params={"image": "dotnet10", "version": "1.0.0"},
        )

        assert response.status_code == 200, response.text
        body = response.json()
        assert body["store"] == "files"
        assert body["storeTitle"] == "Files"
        assert body["reference"].endswith("/team/dotnet10/1.0.0/dotnet10-1.0.0.tar")
        assert body["digest"] == "b" * 64
        assert body["passport"]["image"] == "dotnet10"
        assert body["passport"]["serverPort"] == 8080
        assert any(url.endswith("/manifest.json") for url in seen)
        assert not any(url.endswith(".tar") for url in seen)

        use = h.http.post(
            f"{PREFIX}/stores/files/use",
            json={"image": "dotnet10", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )
        assert use.status_code == 400
        assert use.json()["error"]["code"] == "store.kind_unsupported"


def test_file_passport_unavailable_when_manifest_missing(tmp_path: Path) -> None:
    handler, _seen = _file_handler({})

    def without_manifest(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/manifest.json"):
            return httpx.Response(404)
        return handler(request)

    with Harness(tmp_path, _file_factory(without_manifest)) as h:
        h.put_store("files", _file_document())

        response = h.http.get(
            f"{PREFIX}/stores/files/catalog/passport",
            params={"image": "dotnet10", "version": "1.0.0"},
        )

        assert response.status_code == 404
        error = response.json()["error"]
        assert error["code"] == "store.passport_unavailable"
        assert error["params"]["reason"] == "missing"


def test_store_passport_routes_in_demo_return_system_demo(tmp_path: Path) -> None:
    datadir = tmp_path / "data"
    scrubber = SecretScrubber()
    library = make_library(tmp_path)
    library.current().write_document("store", "corp", _oci_document(), None)
    state = AppState(
        version="0.1.0.dev0",
        config=AppConfig.create(data_dir=datadir, demo=True, port=PORT),
        settings=SettingsStore(datadir / "settings.json"),
        auth=AuthService(BOOTSTRAP, scrubber=scrubber),
        scrubber=scrubber,
        policy=SecurityPolicy(port=PORT),
        port=PORT,
        started_at=utcnow(),
        webui_dir=datadir / "webui",
    )
    engine = make_engine(tmp_path)
    part = build_stores_part(
        library,
        engine=engine,
        data_dir=datadir,
        credentials=FakeCredentials().as_store(),
        client_provider=lambda: None,
        scrubber=scrubber,
        demo=True,
    )
    versioned = APIRouter()
    versioned.include_router(part.router, prefix=PREFIX)
    with TestClient(
        create_app(state, extra_routers=[versioned]),
        base_url=f"http://127.0.0.1:{PORT}",
    ) as http:
        ticket = http.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()["ticket"]
        assert (
            http.post(
                f"{PREFIX}/auth/session", json={"ticket": ticket}, headers=STATE_HEADER_ONLY
            ).status_code
            == 204
        )
        passport = http.get(
            f"{PREFIX}/stores/corp/catalog/passport",
            params={"image": "demo", "version": "1.0.0"},
        )
        assert passport.status_code == 409
        assert passport.json()["error"]["code"] == "system.demo"
        use = http.post(
            f"{PREFIX}/stores/corp/use",
            json={"image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )
        assert use.status_code == 409
        assert use.json()["error"]["code"] == "system.demo"
