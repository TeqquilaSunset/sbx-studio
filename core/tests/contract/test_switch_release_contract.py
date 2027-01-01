"""Контракт маршрута переключения профиля на новую версию выпуска (T-3.14.10, FR-REG-17).

``POST /api/v1/profiles/{id}/switch-release``: 202 и операция
``profile.switch_release``; неизвестный профиль — 404, недопустимая версия и
уже закреплённая версия — 400, без клиента ``sbx`` — 503, демо-режим — 409.
"""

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
        demo: bool = False,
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
            config=AppConfig.create(data_dir=self.data_dir, port=PORT, demo=demo),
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


def test_switch_release_returns_202_operation_and_removes_sandbox(tmp_path: Path) -> None:
    client = LaunchClient()
    client.add_sandbox("opencode-sbx", state="stopped")
    with Harness(tmp_path, client=client) as h:
        h.profiles_store.create(make_profile(image_version="1.0.0", name="opencode-sbx"))

        response = h.http.post(
            f"{PREFIX}/profiles/demo/switch-release",
            json={"version": "2.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "profile.switch_release"
        assert body["object"] == "opencode-sbx"
        assert body["queueClass"] == "sandbox:opencode-sbx"
        assert body["title"] == {
            "code": "op.profile.switch_release",
            "params": {"id": "demo", "title": "Profile demo"},
        }
        done = h.wait_operation(body["id"])
        assert done.status.value == "succeeded"
        assert [step.id for step in done.steps] == ["profile", "sandbox"]
        assert [step.title.code for step in done.steps] == [
            "step.switch.profile",
            "step.switch.sandbox",
        ]
        assert client.remove_calls == ["opencode-sbx"]
        saved = h.profiles_store.get("demo")
        assert saved is not None and saved.image_version == "2.0.0"


def test_switch_release_skips_sandbox_step_without_sandbox(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        h.profiles_store.create(make_profile(image_version="1.0.0", name="opencode-sbx"))

        response = h.http.post(
            f"{PREFIX}/profiles/demo/switch-release",
            json={"version": "1.2.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202
        done = h.wait_operation(response.json()["id"])
        assert done.status.value == "succeeded"
        sandbox_step = next(step for step in done.steps if step.id == "sandbox")
        assert sandbox_step.status.value == "skipped"
        assert sandbox_step.detail == {"sandbox": "opencode-sbx", "reason": "absent"}


def test_switch_release_missing_profile_is_404(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/profiles/missing/switch-release",
            json={"version": "2.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 404
        assert response.json()["error"]["code"] == "profile.not_found"
        assert response.json()["error"]["params"] == {"id": "missing"}


def test_switch_release_invalid_version_is_400(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        h.profiles_store.create(make_profile(image_version="1.0.0"))

        response = h.http.post(
            f"{PREFIX}/profiles/demo/switch-release",
            json={"version": "latest"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 400
        error = response.json()["error"]
        assert error["code"] == "store.version_invalid"
        assert error["params"] == {"version": "latest"}


def test_switch_release_same_version_is_400(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        h.profiles_store.create(make_profile(image_version="1.0.0"))

        response = h.http.post(
            f"{PREFIX}/profiles/demo/switch-release",
            json={"version": "1.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 400
        error = response.json()["error"]
        assert error["code"] == "profile.version_same"
        assert error["params"] == {"id": "demo", "version": "1.0.0"}


def test_switch_release_without_sbx_client_is_503(tmp_path: Path) -> None:
    with Harness(tmp_path, no_sbx=True) as h:
        h.profiles_store.create(make_profile(image_version="1.0.0"))

        response = h.http.post(
            f"{PREFIX}/profiles/demo/switch-release",
            json={"version": "2.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"


def test_switch_release_in_demo_mode_is_409(tmp_path: Path) -> None:
    with Harness(tmp_path, demo=True) as h:
        h.profiles_store.create(make_profile(image_version="1.0.0"))

        response = h.http.post(
            f"{PREFIX}/profiles/demo/switch-release",
            json={"version": "2.0.0"},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 409
        error = response.json()["error"]
        assert error["code"] == "system.demo"
        assert error["params"] == {"action": "profile.switch_release"}
