"""Контракт маршрутов настроек `sbx` и пробы пути к реестру: 200/202/400/503.

Маршруты `api/sbx_settings.py` уже подключены к каркасу; службу корень
композиции кладёт в `state.sbx_settings` — здесь то же делает оснастка, но с
поддельным клиентом (таблица в памяти), чтобы управлять состоянием демона и
составом настроек.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, cast

from fastapi import APIRouter
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.sbx_settings import registry_router
from sbx_studio.api.sbx_settings import router as sbx_settings_router
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.diagnostics.health import HealthDeps, HealthService, RegistryOutcome
from sbx_studio.diagnostics.sbx_settings import MASK, SbxSettingsService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import SettingEntry
from sbx_studio.sbx.models import ClientVersion, ServerVersion, VersionInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


class _StubClient:
    """Подделка SbxApi: версия с заданным состоянием демона и таблица настроек."""

    def __init__(self, entries: list[SettingEntry], *, running: bool = True) -> None:
        self.entries = entries
        self.running = running

    def version(self, *, on_output: Any = None) -> VersionInfo:
        state = "running" if self.running else "stopped"
        return VersionInfo(
            client=ClientVersion(version="v0.57.0"),
            server=ServerVersion(state=state, version="v0.57.0"),
        )

    def settings_list(self, *, on_output: Any = None) -> list[SettingEntry]:
        return self.entries

    def settings_get(self, key: str, *, on_output: Any = None) -> SettingEntry:
        for entry in self.entries:
            if entry.key == key:
                return entry
        raise SbxError("sbx.parse_failed", {"args": ["settings", "get", key]}, "no record")

    def settings_set(
        self, key: str, value: str | bool | int | float, *, on_output: Any = None
    ) -> str:
        for entry in self.entries:
            if entry.key == key:
                entry.value = value
        return ""

    def settings_unset(self, key: str, *, on_output: Any = None) -> str:
        for entry in self.entries:
            if entry.key == key:
                entry.source = "default"
        return ""

    def cancel_active(self) -> int:
        return 0


def _entries() -> list[SettingEntry]:
    return [
        SettingEntry(
            key="proxy",
            value="http://user:s3cret@proxy.corp.example:3128",
            source="default",
            default="",
            type="string",
            requires_restart=True,
        ),
        SettingEntry(
            key="telemetry.disabled",
            value=True,
            source="override",
            default=False,
            type="bool",
            requires_restart=True,
        ),
        SettingEntry(key="kit.allowLocalKits", value=False, source="env", type="bool"),
    ]


class Harness:
    """Каркас API со службой настроек на поддельном клиенте (или без службы)."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        client: _StubClient | None,
        demo: bool = False,
        wire_service: bool = True,
        probe: Any = None,
    ) -> None:
        self.data_dir = tmp_path / "data"
        scrubber = SecretScrubber()
        self.settings = SettingsStore(self.data_dir / "settings.json")
        self.library = LibraryService(self.settings)
        real_client = cast(SbxApi | None, client)
        self.health = HealthService(
            HealthDeps(
                library=self.library,
                data_dir=self.data_dir,
                client=real_client,
                which=lambda _name: None,
                registry_probe=probe,
            )
        )
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(self.data_dir),
            OperationHistory(self.data_dir),
            scrubber,
        )
        config = AppConfig.create(data_dir=self.data_dir, port=PORT, demo=demo)
        self.state = AppState(
            version="0.1.0.dev0",
            config=config,
            settings=self.settings,
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=self.data_dir / "webui",
        )
        if wire_service:
            service = SbxSettingsService(
                client=real_client,
                engine=self.engine,
                health=self.health,
                demo=self.state.demo,
            )
            self.state.sbx_settings = service
        # Маршруты — с версией в пути, как их включает корень композиции (10.2).
        versioned = APIRouter()
        versioned.include_router(sbx_settings_router, prefix=f"{PREFIX}")
        versioned.include_router(registry_router, prefix=f"{PREFIX}")
        self.http = TestClient(
            create_app(self.state, extra_routers=[versioned]),
            base_url=f"http://127.0.0.1:{PORT}",
        )

    def __enter__(self) -> Harness:
        self.http.__enter__()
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
        self.http.__exit__(*exc)

    def wait_operation(self, operation_id: str, timeout: float = 5.0) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            operation = self.engine.get(operation_id)
            if operation is not None and operation.status.value in {
                "succeeded",
                "failed",
                "interrupted",
            }:
                return operation.model_dump(mode="json", by_alias=True)
            time.sleep(0.02)
        raise AssertionError("operation never reached a terminal state")


# --- GET /sbx/settings -----------------------------------------------------------


def test_settings_table_is_masked_and_grouped(tmp_path: Path) -> None:
    with Harness(tmp_path, client=_StubClient(_entries())) as h:
        response = h.http.get(f"{PREFIX}/sbx/settings", headers=STATE_HEADER_ONLY)
        assert response.status_code == 200
        body = response.json()
        assert body["checkedAt"]
        by_key = {row["key"]: row for row in body["entries"]}
        # Учётные данные в адресе наружу не идут.
        assert by_key["proxy"]["value"] == f"http://user:{MASK}@proxy.corp.example:3128"
        assert by_key["proxy"]["masked"] is True
        assert by_key["proxy"]["locked"] is False
        assert by_key["proxy"]["overridden"] is False
        assert by_key["proxy"]["requiresRestart"] is True
        assert by_key["telemetry.disabled"]["overridden"] is True
        assert by_key["kit.allowLocalKits"]["locked"] is True
        # Карточка собирается из присутствующих ключей, в порядке ответа.
        proxy_card = next(card for card in body["cards"] if card["id"] == "proxy")
        assert proxy_card["keys"] == ["proxy"]


def test_settings_table_without_service_is_503(tmp_path: Path) -> None:
    with Harness(tmp_path, client=_StubClient(_entries()), wire_service=False) as h:
        response = h.http.get(f"{PREFIX}/sbx/settings", headers=STATE_HEADER_ONLY)
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"


def test_settings_table_with_stopped_daemon_is_503(tmp_path: Path) -> None:
    stub = _StubClient(_entries(), running=False)
    with Harness(tmp_path, client=stub) as h:
        response = h.http.get(f"{PREFIX}/sbx/settings", headers=STATE_HEADER_ONLY)
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "daemon.not_running"


# --- POST /sbx/settings/{key} ------------------------------------------------------


def test_set_submits_operation_with_key_object(tmp_path: Path) -> None:
    with Harness(tmp_path, client=_StubClient(_entries())) as h:
        response = h.http.post(
            f"{PREFIX}/sbx/settings/telemetry.disabled",
            json={"value": False},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "settings.apply"
        assert body["queueClass"] == "settings"
        assert body["object"] == "telemetry.disabled"
        assert body["title"] == {
            "code": "op.settings.apply",
            "params": {"key": "telemetry.disabled"},
        }
        done = h.wait_operation(body["id"])
        assert done["status"] == "succeeded"
        assert [step["id"] for step in done["steps"]] == ["command", "verify"]


def test_set_unknown_key_is_400_with_params(tmp_path: Path) -> None:
    with Harness(tmp_path, client=_StubClient(_entries())) as h:
        response = h.http.post(
            f"{PREFIX}/sbx/settings/no.such.key",
            json={"value": True},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 400
        error = response.json()["error"]
        assert error["code"] == "sbx_setting.unknown_key"
        assert error["params"]["key"] == "no.such.key"


def test_set_locked_setting_is_400_with_source(tmp_path: Path) -> None:
    with Harness(tmp_path, client=_StubClient(_entries())) as h:
        response = h.http.post(
            f"{PREFIX}/sbx/settings/kit.allowLocalKits",
            json={"value": True},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 400
        error = response.json()["error"]
        assert error["code"] == "sbx_setting.locked"
        assert error["params"]["source"] == "env"


def test_set_type_mismatch_is_400_with_expected_and_got(tmp_path: Path) -> None:
    with Harness(tmp_path, client=_StubClient(_entries())) as h:
        response = h.http.post(
            f"{PREFIX}/sbx/settings/telemetry.disabled",
            json={"value": "yes"},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 400
        error = response.json()["error"]
        assert error["code"] == "sbx_setting.type_mismatch"
        assert error["params"]["expected"] == "bool"
        assert error["params"]["got"] == "string"


def test_set_masked_value_is_400(tmp_path: Path) -> None:
    with Harness(tmp_path, client=_StubClient(_entries())) as h:
        response = h.http.post(
            f"{PREFIX}/sbx/settings/proxy",
            json={"value": f"http://user:{MASK}@proxy:3128"},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 400
        error = response.json()["error"]
        assert error["code"] == "sbx_setting.masked_value"
        assert error["params"]["key"] == "proxy"


def test_set_with_stopped_daemon_is_503(tmp_path: Path) -> None:
    stub = _StubClient(_entries(), running=False)
    with Harness(tmp_path, client=stub) as h:
        response = h.http.post(
            f"{PREFIX}/sbx/settings/telemetry.disabled",
            json={"value": False},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "daemon.not_running"


# --- DELETE /sbx/settings/{key} ------------------------------------------------------


def test_unset_submits_operation(tmp_path: Path) -> None:
    with Harness(tmp_path, client=_StubClient(_entries())) as h:
        response = h.http.delete(
            f"{PREFIX}/sbx/settings/telemetry.disabled",
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "settings.unset"
        assert body["object"] == "telemetry.disabled"
        assert body["title"] == {
            "code": "op.settings.unset",
            "params": {"key": "telemetry.disabled"},
        }
        done = h.wait_operation(body["id"])
        assert done["status"] == "succeeded"
        assert done["steps"][1]["detail"] == {"key": "telemetry.disabled"}


def test_unset_without_override_is_400(tmp_path: Path) -> None:
    with Harness(tmp_path, client=_StubClient(_entries())) as h:
        response = h.http.delete(f"{PREFIX}/sbx/settings/proxy", headers=STATE_HEADER_ONLY)
        assert response.status_code == 400
        error = response.json()["error"]
        assert error["code"] == "sbx_setting.no_override"
        assert error["params"]["key"] == "proxy"


# --- POST /system/registry-path ------------------------------------------------------


def _probe(outcome: RegistryOutcome) -> Any:
    async def probe() -> RegistryOutcome:
        return outcome

    return probe


def test_registry_path_healthy_on_401(tmp_path: Path) -> None:
    probe = _probe(RegistryOutcome(status="ok", http_status=401))
    with Harness(tmp_path, client=_StubClient(_entries()), probe=probe) as h:
        response = h.http.post(f"{PREFIX}/system/registry-path", headers=STATE_HEADER_ONLY)
        assert response.status_code == 200
        body = response.json()
        assert body["status"] == "healthy"
        assert body["httpStatus"] == 401
        assert body["elapsedMs"] is not None
        assert body["url"]
        assert body["checkedAt"]


def test_registry_path_proxy_or_channel_on_5xx(tmp_path: Path) -> None:
    probe = _probe(RegistryOutcome(status="proxy", http_status=502))
    with Harness(tmp_path, client=_StubClient(_entries()), probe=probe) as h:
        response = h.http.post(f"{PREFIX}/system/registry-path", headers=STATE_HEADER_ONLY)
        assert response.status_code == 200
        assert response.json()["status"] == "proxy_or_channel"


def test_registry_path_network_on_transport_failure(tmp_path: Path) -> None:
    async def probe() -> RegistryOutcome:
        raise RuntimeError("dns is broken")

    with Harness(tmp_path, client=_StubClient(_entries()), probe=probe) as h:
        response = h.http.post(f"{PREFIX}/system/registry-path", headers=STATE_HEADER_ONLY)
        assert response.status_code == 200
        assert response.json()["status"] == "network"


def test_registry_path_in_demo_is_503(tmp_path: Path) -> None:
    with Harness(tmp_path, client=_StubClient(_entries()), demo=True) as h:
        response = h.http.post(f"{PREFIX}/system/registry-path", headers=STATE_HEADER_ONLY)
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "registry_path.demo"


def test_registry_path_without_service_is_503(tmp_path: Path) -> None:
    with Harness(tmp_path, client=_StubClient(_entries()), wire_service=False) as h:
        response = h.http.post(f"{PREFIX}/system/registry-path", headers=STATE_HEADER_ONLY)
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"
