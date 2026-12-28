"""Контракт маршрута запуска профиля через приложение: 202, 404, 503."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from fastapi.testclient import TestClient
from unit.launch.fakes import (
    LaunchClient,
    make_engine,
    make_library,
    make_profile,
    mock_transport,
    template,
)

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
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.registry.launches import LaunchRecordStore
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


class Harness:
    """Каркас API и часть запуска профиля на заглушках."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        client: LaunchClient | None = None,
        no_sbx: bool = False,
        registry_releases: Any = None,
    ) -> None:
        if not no_sbx and client is None:
            client = LaunchClient()
        self.client = None if no_sbx else client
        self.data_dir = tmp_path / "data"
        self.library = make_library(tmp_path)
        self.engine = make_engine(tmp_path)
        scrubber = SecretScrubber()
        self.settings = SettingsStore(self.data_dir / "settings.json")
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=self.data_dir, port=PORT),
            settings=self.settings,
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=self.data_dir / "webui",
        )
        self.profiles_store = ProfileStore(self.data_dir)
        profiles = ProfileService(
            store=self.profiles_store,
            settings=self.settings,
            client=self.client.as_api() if self.client is not None else None,
            credentials=None,
        )
        part = build_launch_part(
            self.state,
            profiles=profiles,
            engine=self.engine,
            client=self.client.as_api() if self.client is not None else None,
            library=self.library,
            opener=lambda _url: True,
            transport=mock_transport(api=401),
            registry_releases=registry_releases,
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


def test_launch_with_corrupt_launches_file_fails_with_coded_error(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    launches = LaunchRecordStore(data_dir)
    launches.path.parent.mkdir(parents=True, exist_ok=True)
    launches.path.write_text("{broken", encoding="utf-8")
    resolver = DefaultRegistryReleaseResolver(
        publications=PublicationStore(data_dir),
        launches=launches,
    )
    client = LaunchClient()
    client.templates = []
    with Harness(tmp_path, client=client, registry_releases=resolver) as h:
        h.library.current().write_document(
            "store",
            "corp",
            {
                "schema": 1,
                "title": "Corp registry",
                "kind": "oci",
                "endpoint": "registry.example.test",
                "namespace": "sbx",
                "auth": {"method": "anonymous"},
            },
            None,
        )
        h.profiles_store.create(make_profile("demo", name="opencode-sbx", primary=None))

        response = h.http.post(f"{PREFIX}/profiles/demo/launch", headers=STATE_HEADER_ONLY)

        assert response.status_code == 202
        done = h.wait_operation(response.json()["id"])
        assert done.status.value == "failed"
        assert done.error is not None
        assert done.error.code == "store.storage_corrupt"
        assert done.error.params == {"file": "launches.json", "kind": "launches"}
        assert len(list(launches.path.parent.glob("launches.json.corrupt-*"))) == 1


def test_launch_profile_returns_202_and_starts_operation(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [template()]
    with Harness(tmp_path, client=client) as h:
        h.profiles_store.create(
            make_profile("demo", name="opencode-sbx", primary=None, mode="none")
        )

        response = h.http.post(f"{PREFIX}/profiles/demo/launch", headers=STATE_HEADER_ONLY)

        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "profile.launch"
        assert body["object"] == "opencode-sbx"
        assert body["queueClass"] == "sandbox:opencode-sbx"
        assert body["title"] == {
            "code": "op.profile.launch",
            "params": {"id": "demo", "title": "Profile demo"},
        }
        done = h.wait_operation(body["id"])
        assert done.status.value == "succeeded"
        done_step = next(step for step in done.steps if step.id == "done")
        assert done_step.detail == {
            "address": None,
            "sandbox": "opencode-sbx",
            "protected": False,
        }


def test_launch_missing_profile_is_404(tmp_path: Path) -> None:
    with Harness(tmp_path, client=LaunchClient()) as h:
        response = h.http.post(f"{PREFIX}/profiles/missing/launch", headers=STATE_HEADER_ONLY)

        assert response.status_code == 404
        error = response.json()["error"]
        assert error["code"] == "profile.not_found"
        assert error["params"] == {"id": "missing"}


def test_launch_without_sbx_client_is_503(tmp_path: Path) -> None:
    with Harness(tmp_path, no_sbx=True) as h:
        h.profiles_store.create(make_profile("demo", primary=None, mode="none"))

        response = h.http.post(f"{PREFIX}/profiles/demo/launch", headers=STATE_HEADER_ONLY)

        assert response.status_code == 503
        error = response.json()["error"]
        assert error["code"] == "system.no_sbx"
