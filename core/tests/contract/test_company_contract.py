"""Контракт маршрутов профиля компании (FR-REG-14, T-3.14.16).

Приложение собирается целиком: сеанс выдаётся билетом, как в настоящем
запуске. Клиент хранилища подменён — сетевых запросов нет.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, cast

from fastapi import APIRouter
from fastapi.testclient import TestClient
from unit.distribution.fakes import make_engine
from unit.profiles.fakes import FakeCredentials

from sbx_studio.api.app import create_app
from sbx_studio.api.company import build_company_router
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.company.service import CompanyProfileService
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.registry.oci import CompanyProfileArtifact
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import SettingEntry
from sbx_studio.sbx.models import (
    ClientVersion,
    DiagnoseCheck,
    DiagnoseReport,
    ServerVersion,
    VersionInfo,
)
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
PROFILE_TEXT = """\
schema: 1
title: Профиль компании «Пример»
version: "2027.01"
updatedAt: "2027-01-01T10:00:00Z"
sbx:
  proxy: http://proxy.corp.example:8080
  telemetry: false
app:
  defaultResources:
    cpus: 2
    memory: 4g
"""
DIGEST = "sha256:" + "d" * 64


class _ProfileClient:
    def __init__(self, text: str | None) -> None:
        self.text = text

    async def fetch_company_profile(self, namespace: str | None = None) -> Any:
        if self.text is None:
            return None
        return CompanyProfileArtifact(
            digest=DIGEST,
            text=self.text,
            labels={"io.sbx-studio.role": "company-profile"},
        )

    async def aclose(self) -> None:
        return None


class _SbxStub:
    def_version = VersionInfo(
        client=ClientVersion(version="v0.57.0"),
        server=ServerVersion(state="running", version="v0.57.0"),
    )

    def __init__(self) -> None:
        self.entries = [
            SettingEntry(key="proxy", value="", source="default", default="", type="string"),
            SettingEntry(
                key="telemetry.disabled",
                value=False,
                source="default",
                default=False,
                type="bool",
            ),
        ]

    def version(self, *, on_output: Any = None) -> VersionInfo:
        return self.def_version

    def settings_list(self, *, on_output: Any = None) -> list[SettingEntry]:
        return self.entries

    def settings_get(self, key: str, *, on_output: Any = None) -> SettingEntry:
        for entry in self.entries:
            if entry.key == key:
                return entry
        raise AssertionError(f"no setting {key}")

    def settings_set(
        self, key: str, value: str | bool | int | float, *, on_output: Any = None
    ) -> str:
        for entry in self.entries:
            if entry.key == key:
                if entry.type == "bool":
                    entry.value = str(value) == "true"
                else:
                    entry.value = str(value)
        return ""

    def policy_init(self, mode: str, *, on_output: Any = None) -> str:
        return f"Initialized global network policy {mode}"

    def diagnose(self, *, on_output: Any = None) -> DiagnoseReport:
        return DiagnoseReport(
            checks=[
                DiagnoseCheck(
                    id="global-network-policy",
                    status="warn",
                    message="not initialized",
                )
            ]
        )

    def cancel_active(self) -> int:
        return 0

    def as_api(self) -> SbxApi:
        return cast(SbxApi, self)


def _wait_record(harness: Harness, timeout: float = 5.0) -> None:
    """Ждёт запись о применении: операция идёт в фоновом цикле TestClient."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if harness.settings.data.company_profile is not None:
            return
        time.sleep(0.01)
    raise AssertionError("company profile apply did not finish in time")


def _oci_document() -> dict[str, Any]:
    return {
        "schema": 1,
        "title": "Корпоративный Nexus",
        "kind": "oci",
        "endpoint": "registry.example.test",
        "namespace": "releases",
        "auth": {"method": "anonymous"},
    }


def _file_document() -> dict[str, Any]:
    return {
        "schema": 1,
        "title": "Файлы",
        "kind": "file",
        "endpoint": "https://files.example.test",
        "namespace": "team",
        "auth": {"method": "anonymous"},
        "file": {"type": "nexus-raw", "repository": "templates"},
    }


class Harness:
    def __init__(
        self,
        tmp_path: Path,
        *,
        profile_text: str | None = PROFILE_TEXT,
        demo: bool = False,
        with_client: bool = True,
    ) -> None:
        data_dir = tmp_path / "data"
        self.scrubber = SecretScrubber()
        self.settings = SettingsStore(data_dir / "settings.json")
        self.library = LibraryService(self.settings)
        self.library.create_library(tmp_path / "lib", "Test library")
        bound = self.library.current()
        bound.write_document("store", "corp", _oci_document(), None)
        bound.write_document("store", "files", _file_document(), None)
        self.engine: OperationEngine = make_engine(tmp_path)
        self.sbx = _SbxStub()
        self.profile_client = _ProfileClient(profile_text)
        self.service = CompanyProfileService(
            self.library,
            self.settings,
            client=self.sbx.as_api() if with_client else None,
            engine=self.engine,
            scrubber=self.scrubber,
            client_factory=lambda _store, _password, _ca: self.profile_client,
            credentials=FakeCredentials().as_store(),
            demo=demo,
        )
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
        versioned = APIRouter()
        versioned.include_router(build_company_router(self.service), prefix=PREFIX)
        self._client = TestClient(
            create_app(self.state, extra_routers=[versioned]),
            base_url=f"http://127.0.0.1:{PORT}",
        )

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


def test_summary_contract(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.get(f"{PREFIX}/stores/corp/company-profile")
        assert response.status_code == 200, response.text
        body = response.json()
        assert set(body) == {"found", "title", "version", "updatedAt", "digest"}
        assert body == {
            "found": True,
            "title": "Профиль компании «Пример»",
            "version": "2027.01",
            "updatedAt": "2027-01-01T10:00:00Z",
            "digest": DIGEST,
        }

    with Harness(tmp_path / "missing", profile_text=None) as h:
        response = h.http.get(f"{PREFIX}/stores/corp/company-profile")
        assert response.status_code == 200
        body = response.json()
        assert body["found"] is False
        assert body["digest"] is None


def test_summary_errors_contract(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        unknown = h.http.get(f"{PREFIX}/stores/nope/company-profile")
        assert unknown.status_code == 404
        assert unknown.json()["error"]["code"] == "store.not_found"

        files = h.http.get(f"{PREFIX}/stores/files/company-profile")
        assert files.status_code == 400
        assert files.json()["error"]["code"] == "store.kind_unsupported"

        applied = h.http.post(
            f"{PREFIX}/stores/corp/company-profile/apply", headers=STATE_HEADER_ONLY
        )
        assert applied.status_code == 202, applied.text
        body = applied.json()
        assert body["type"] == "company.apply"
        assert body["title"] == {
            "code": "op.company.apply",
            "params": {"store": "Корпоративный Nexus"},
        }
        _wait_record(h)


def test_preview_contract(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.get(f"{PREFIX}/stores/corp/company-profile/preview")
        assert response.status_code == 200, response.text
        body = response.json()
        assert set(body) == {
            "found",
            "storeId",
            "title",
            "version",
            "updatedAt",
            "digest",
            "changes",
            "applied",
        }
        assert body["found"] is True
        assert body["storeId"] == "corp"
        assert body["applied"] is False
        ids = [item["id"] for item in body["changes"]]
        assert ids == [
            "sbx.proxy",
            "sbx.telemetry",
            "app.defaultResources",
        ]
        assert all(set(item) == {"id", "current", "target", "changed"} for item in body["changes"])
        proxy = body["changes"][0]
        assert proxy == {
            "id": "sbx.proxy",
            "current": "",
            "target": "http://proxy.corp.example:8080",
            "changed": True,
        }

    with Harness(tmp_path / "missing", profile_text=None) as h:
        response = h.http.get(f"{PREFIX}/stores/corp/company-profile/preview")
        assert response.status_code == 200
        body = response.json()
        assert body["found"] is False
        assert body["changes"] == []
        assert body["applied"] is False


def test_preview_invalid_profile_contract(tmp_path: Path) -> None:
    with Harness(tmp_path, profile_text="schema: 1\ntitle: [\n") as h:
        response = h.http.get(f"{PREFIX}/stores/corp/company-profile/preview")
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "company.profile_invalid"


def test_apply_in_demo_returns_conflict(tmp_path: Path) -> None:
    with Harness(tmp_path, demo=True) as h:
        response = h.http.post(
            f"{PREFIX}/stores/corp/company-profile/apply", headers=STATE_HEADER_ONLY
        )
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "system.demo"


def test_apply_without_client_returns_503(tmp_path: Path) -> None:
    with Harness(tmp_path, with_client=False) as h:
        response = h.http.post(
            f"{PREFIX}/stores/corp/company-profile/apply", headers=STATE_HEADER_ONLY
        )
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"
