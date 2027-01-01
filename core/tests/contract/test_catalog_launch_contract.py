"""Контракт запуска выпуска из каталога одной операцией (T-3.14.6, FR-REG-15).

``POST /api/v1/catalog/launch``: 202 и операция ``profile.launch``; первый
запуск создаёт образ по паспорту схемы 2, профиль и запись ``LaunchRecord``;
повторный использует существующий профиль; неизвестное хранилище и выпуск —
404; демо-режим — 409 ``system.demo``. При отсутствии ключа провайдера
операция падает ``provider.key_missing`` до создания песочницы.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter
from fastapi.testclient import TestClient
from unit.launch.fakes import (
    LaunchClient,
    make_engine,
    make_library,
    mock_transport,
    template,
)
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
from sbx_studio.app.launch_part import build_launch_part
from sbx_studio.app.state import AppState
from sbx_studio.app.stores_part import build_stores_part
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.registry.launches import LaunchRecordStore
from sbx_studio.registry.oci import OciRegistryClient
from sbx_studio.registry.oci_passport import (
    PassportProvider,
    ReleasePassport,
    passport_to_labels,
)
from sbx_studio.registry.publications import PublicationStore
from sbx_studio.registry.resolution import DefaultRegistryReleaseResolver
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


def _provider(provider_id: str = "corp") -> PassportProvider:
    return PassportProvider.model_validate(
        {
            "id": provider_id,
            "schema": 1,
            "title": "Corp Provider",
            "endpoint": "https://corp.example.test/v1",
            "local": False,
            "auth": {"secret": {"env": "CORP_API_KEY", "host": "corp.example.test"}},
            "network": {"groups": [], "hostServices": []},
            "certificates": [],
            "models": [{"id": "corp-model-1"}],
            "defaultModel": "corp-model-1",
        }
    )


def _passport(
    image: str = "demo",
    version: str = "1.0.0",
    *,
    provider: str | None = "corp",
    schema: int = 2,
) -> ReleasePassport:
    data: dict[str, Any] = {
        "schema": schema,
        "image": image,
        "version": version,
        "title": "Demo release",
        "agent_kind": "opencode",
        "agent_release": "1.2.3",
        "server_port": 8080,
        "network_allow": ["corp.example.test", "*.example.test:443"],
        "env": ["CORP_API_KEY"],
        "provider": provider,
        "certificates": [],
        "sbx_version": "v0.56.0",
        "library_schema": 1,
        "created_at": "2026-12-18T10:00:00.000Z",
        "size": 1200,
        "sha256": "b" * 64,
    }
    if schema >= 2 and provider is not None:
        data["providers"] = [_provider(provider)]
        data["resources"] = {"cpus": 2, "memory": "4g"}
    return ReleasePassport.model_validate(data)


def _template(image: str = "demo", version: str = "1.0.0") -> Any:
    return template(repository=f"docker.io/library/{image}", tag=version)


def _oci_document() -> dict[str, Any]:
    return {
        "schema": 1,
        "title": "Corp registry",
        "kind": "oci",
        "endpoint": "registry.example.test",
        "namespace": "sbx",
        "auth": {"method": "anonymous"},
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


class Harness:
    """Каркас API: хранилища, паспорта, профили и запуск на подделках."""

    def __init__(
        self,
        tmp_path: Path,
        factory: Callable[..., Any] | None = None,
        *,
        demo: bool = False,
        client: LaunchClient | None = None,
        no_sbx: bool = False,
    ) -> None:
        data_dir = tmp_path / "data"
        self.library = make_library(tmp_path)
        self.engine = make_engine(tmp_path)
        self.launches = LaunchRecordStore(data_dir)
        self.publications = PublicationStore(data_dir)
        self.scrubber = SecretScrubber()
        self.credentials = FakeCredentials()
        self.client = None if no_sbx else (client if client is not None else LaunchClient())
        self.settings = SettingsStore(data_dir / "settings.json")
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=data_dir, demo=demo, port=PORT),
            settings=self.settings,
            auth=AuthService(BOOTSTRAP, scrubber=self.scrubber),
            scrubber=self.scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=data_dir / "webui",
        )
        self.profiles_store = ProfileStore(data_dir)
        self.profiles = ProfileService(
            store=self.profiles_store,
            settings=self.settings,
            client=self.client.as_api() if self.client is not None else None,
            credentials=None,
        )
        self.stores = build_stores_part(
            self.library,
            engine=self.engine,
            data_dir=data_dir,
            publications=self.publications,
            launches=self.launches,
            credentials=self.credentials.as_store(),
            client_provider=lambda: None,
            scrubber=self.scrubber,
            store_client_factory=factory,
            demo=demo,
        )
        resolver = (
            None
            if demo
            else DefaultRegistryReleaseResolver(
                publications=self.publications,
                launches=self.launches,
                credentials=self.credentials.as_store(),
                scrubber=self.scrubber,
                client_factory=factory,
            )
        )
        self.launch = build_launch_part(
            self.state,
            profiles=self.profiles,
            engine=self.engine,
            client=self.client.as_api() if self.client is not None else None,
            library=self.library,
            opener=lambda _url: True,
            transport=mock_transport(),
            registry_releases=resolver,
            passports=self.stores.passports,
        )
        versioned = APIRouter()
        versioned.include_router(self.stores.router, prefix=PREFIX)
        versioned.include_router(self.launch.router, prefix=PREFIX)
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

    def wait_operation(self, operation_id: str, timeout: float = 5.0) -> Any:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            operation = self.engine.get(operation_id)
            if operation is not None and operation.status.value in {
                "succeeded",
                "failed",
                "interrupted",
            }:
                return operation
            time.sleep(0.02)
        raise AssertionError("operation never reached a terminal state")


def _launch_harness(
    tmp_path: Path,
    *,
    registry: FakeRegistry | None = None,
    passport: ReleasePassport | None = None,
    client: LaunchClient | None = None,
    no_sbx: bool = False,
) -> Harness:
    """Каркас с выпуском схемы 2 в поддельном реестре."""
    registry = registry if registry is not None else FakeRegistry(namespace="sbx")
    passport = passport if passport is not None else _passport()
    synthetic = make_image(labels=passport_to_labels(passport))
    registry.seed_image(passport.image, passport.version, synthetic)
    scrubber = SecretScrubber()
    return Harness(
        tmp_path,
        _oci_factory(registry, scrubber),
        client=client,
        no_sbx=no_sbx,
    )


def test_catalog_launch_creates_image_profile_and_record(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [_template()]
    client.secret_envs = {"CORP_API_KEY"}
    with _launch_harness(tmp_path, client=client) as h:
        h.put_store("corp", _oci_document())

        response = h.http.post(
            f"{PREFIX}/catalog/launch",
            json={"storeId": "corp", "image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202, response.text
        body = response.json()
        assert body["type"] == "profile.launch"
        assert body["object"] == "demo"
        done = h.wait_operation(body["id"])
        assert done.status.value == "succeeded"
        assert done.steps[-1].detail["sandbox"] == "demo"

        image = h.library.current().read_document("image", "demo").model
        assert image.provider == "corp"
        assert image.version == "1.0.0"
        assert image.resources.cpus == 2
        assert image.resources.memory == "4g"
        assert image.env == {"CORP_API_KEY": ""}
        provider = h.library.current().read_document("provider", "corp").model
        assert provider.endpoint == "https://corp.example.test/v1"

        views = h.profiles.views().profiles
        assert len(views) == 1
        profile = views[0].profile
        assert profile.id == "demo"
        assert profile.title == "Demo release"
        assert profile.image == "demo"
        assert profile.image_version == "1.0.0"
        assert profile.provider == "corp"
        assert profile.sandbox.name == "demo"
        assert profile.sandbox.workspaces.primary is None
        assert profile.sandbox.workspaces.additional == []
        assert profile.launch.open_client == "browser"

        records = h.launches.list_records(
            image="demo", version="1.0.0", library_id=h.library.current().id
        )
        assert len(records) == 1
        assert records[0].store == "corp"
        assert records[0].reference == "registry.example.test/sbx/demo:1.0.0"

        # Повторный запуск использует существующий профиль и не дублирует его
        client.sandbox_env_vars["demo"] = {"CORP_API_KEY"}
        repeated = h.http.post(
            f"{PREFIX}/catalog/launch",
            json={"storeId": "corp", "image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )
        assert repeated.status_code == 202, repeated.text
        second = h.wait_operation(repeated.json()["id"])
        assert second.status.value == "succeeded"
        assert len(h.profiles.views().profiles) == 1


def test_catalog_launch_reuses_profile_without_pinned_version(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [_template()]
    client.secret_envs = {"CORP_API_KEY"}
    with _launch_harness(tmp_path, client=client) as h:
        h.put_store("corp", _oci_document())
        from sbx_studio.profiles.models import ProfileRequest

        h.profiles.create(
            ProfileRequest(
                id="my-demo",
                title="Мой профиль",
                image="demo",
                image_version=None,
                provider=None,
            )
        )

        response = h.http.post(
            f"{PREFIX}/catalog/launch",
            json={"storeId": "corp", "image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202, response.text
        done = h.wait_operation(response.json()["id"])
        assert done.status.value == "succeeded"
        profiles = [view.profile for view in h.profiles.views().profiles]
        assert [profile.id for profile in profiles] == ["my-demo"]
        assert profiles[0].image_version is None


def test_catalog_launch_profile_id_gets_suffix_when_taken(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [_template()]
    client.secret_envs = {"CORP_API_KEY"}
    with _launch_harness(tmp_path, client=client) as h:
        h.put_store("corp", _oci_document())
        from sbx_studio.profiles.models import ProfileRequest

        h.profiles.create(
            ProfileRequest(
                id="demo",
                title="Чужой профиль",
                image="other",
                image_version="9.9.9",
            )
        )

        response = h.http.post(
            f"{PREFIX}/catalog/launch",
            json={"storeId": "corp", "image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202, response.text
        done = h.wait_operation(response.json()["id"])
        assert done.status.value == "succeeded"
        ids = sorted(view.profile.id for view in h.profiles.views().profiles)
        assert ids == ["demo", "demo-2"]


def test_catalog_launch_keeps_existing_image_and_records_launch(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [_template()]
    with _launch_harness(tmp_path, client=client) as h:
        h.put_store("corp", _oci_document())
        h.library.current().write_document(
            "image",
            "demo",
            {
                "schema": 1,
                "title": "Своя запись",
                "version": "1.0.0",
                "agent": {"kind": "opencode"},
                "provider": "corp",
            },
            None,
        )
        h.library.current().write_document(
            "provider",
            "corp",
            {
                "schema": 1,
                "title": "Corp Provider",
                "endpoint": "https://corp.example.test/v1",
            },
            None,
        )

        response = h.http.post(
            f"{PREFIX}/catalog/launch",
            json={"storeId": "corp", "image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202, response.text
        done = h.wait_operation(response.json()["id"])
        assert done.status.value == "succeeded"
        image = h.library.current().read_document("image", "demo").model
        assert image.title == "Своя запись"
        records = h.launches.list_records(
            image="demo", version="1.0.0", library_id=h.library.current().id
        )
        assert len(records) == 1
        assert records[0].store == "corp"


def test_catalog_launch_missing_store_and_release_errors(tmp_path: Path) -> None:
    with _launch_harness(tmp_path) as h:
        h.put_store("corp", _oci_document())

        missing_store = h.http.post(
            f"{PREFIX}/catalog/launch",
            json={"storeId": "ghost", "image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )
        assert missing_store.status_code == 404
        assert missing_store.json()["error"]["code"] == "store.not_found"
        assert missing_store.json()["error"]["params"] == {"value": "ghost"}

        missing_release = h.http.post(
            f"{PREFIX}/catalog/launch",
            json={"storeId": "corp", "image": "demo", "version": "9.9.9"},
            headers=STATE_HEADER_ONLY,
        )
        assert missing_release.status_code == 404
        assert missing_release.json()["error"]["code"] == "store.release_not_found"

        bad_version = h.http.post(
            f"{PREFIX}/catalog/launch",
            json={"storeId": "corp", "image": "demo", "version": "latest"},
            headers=STATE_HEADER_ONLY,
        )
        assert bad_version.status_code == 400
        assert bad_version.json()["error"]["code"] == "store.version_invalid"

        assert h.profiles.views().profiles == []


def test_catalog_launch_in_demo_returns_system_demo(tmp_path: Path) -> None:
    with Harness(tmp_path, demo=True) as h:
        h.put_store("corp", _oci_document())

        response = h.http.post(
            f"{PREFIX}/catalog/launch",
            json={"storeId": "corp", "image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 409
        error = response.json()["error"]
        assert error["code"] == "system.demo"
        assert error["params"] == {"action": "catalog.launch"}
        assert h.profiles.views().profiles == []


def test_catalog_launch_without_sbx_client_is_503(tmp_path: Path) -> None:
    with _launch_harness(tmp_path, no_sbx=True) as h:
        h.put_store("corp", _oci_document())

        response = h.http.post(
            f"{PREFIX}/catalog/launch",
            json={"storeId": "corp", "image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"
        assert h.profiles.views().profiles == []


def test_catalog_launch_without_provider_key_fails_before_sandbox_creation(
    tmp_path: Path,
) -> None:
    client = LaunchClient()
    client.templates = [_template()]
    with _launch_harness(tmp_path, client=client) as h:
        h.put_store("corp", _oci_document())

        response = h.http.post(
            f"{PREFIX}/catalog/launch",
            json={"storeId": "corp", "image": "demo", "version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202, response.text
        done = h.wait_operation(response.json()["id"])
        assert done.status.value == "failed"
        assert done.error is not None
        assert done.error.code == "provider.key_missing"
        assert done.error.params == {"provider": "corp", "env": "CORP_API_KEY"}
        assert done.error.hints == ["provider.hint.add_key"]
        check = next(step for step in done.steps if step.id == "check")
        assert check.status.value == "failed"
        assert client.create_calls == []
        assert client.list_secrets_calls == [None]
