"""Контракт маршрутов `/api/v1/system/{logout,update,reset}`: 202 и операция, 503.

Маршруты живут в постоянном роутере `api/maintenance.py`; службу обслуживания
корень композиции кладёт в `state.maintenance` — оснастка делает то же.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, cast

from fastapi import APIRouter
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.maintenance import router as maintenance_router
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.diagnostics.daemon import DaemonService
from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.diagnostics.maintenance import MaintenanceService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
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


class Harness:
    """Каркас API со службой обслуживания на подделке или без `sbx`."""

    def __init__(self, tmp_path: Path, *, no_sbx: bool = False, demo: bool = False) -> None:
        self.data_dir = tmp_path / "data"
        scrubber = SecretScrubber()
        self.settings = SettingsStore(self.data_dir / "settings.json")
        self.library = LibraryService(self.settings)
        self.client: SbxApi | None = None if no_sbx else FakeSbx(RecordStore(FIXTURES))
        self.health = HealthService(
            HealthDeps(
                library=self.library,
                data_dir=self.data_dir,
                client=self.client,
                client_path="C:/tools/sbx.exe",
                disk_usage=lambda _path: (100, 10, 50 * 1024**3),
                which=lambda _name: None,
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
        daemon = DaemonService(
            client=self.client,
            engine=self.engine,
            health=self.health,
            settings=self.settings,
            demo=self.state.demo,
        )
        maintenance = MaintenanceService(
            client=self.client,
            engine=self.engine,
            health=self.health,
            settings=self.settings,
            daemon=daemon,
            demo=self.state.demo,
        )
        self.state.maintenance = maintenance
        # Роутер обслуживания — постоянный `api/maintenance`; каркас получает его
        # через extra_routers с префиксом версии, как корень композиции.
        versioned = APIRouter()
        versioned.include_router(maintenance_router, prefix=PREFIX)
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


def _submit(h: Harness, path: str, **kwargs: Any) -> dict[str, Any]:
    response = h.http.post(f"{PREFIX}{path}", headers=STATE_HEADER_ONLY, **kwargs)
    assert response.status_code == 202, (path, response.status_code, response.text)
    return cast(dict[str, Any], response.json())


def test_routes_submit_operations_of_right_types(tmp_path: Path) -> None:
    """202 и операции `system.{logout,update,reset}` в очереди настроек."""
    with Harness(tmp_path) as h:
        logout = _submit(h, "/system/logout")
        assert logout["type"] == "system.logout"
        assert logout["queueClass"] == "settings"
        assert logout["title"] == {"code": "op.system.logout", "params": {}}
        assert logout["cancellable"] is True

        update = _submit(h, "/system/update")
        assert update["type"] == "system.update"
        assert update["title"] == {"code": "op.system.update", "params": {}}
        assert update["cancellable"] is True

        reset = _submit(h, "/system/reset", json={"preserveSecrets": True})
        assert reset["type"] == "system.reset"
        assert reset["title"] == {"code": "op.system.reset", "params": {}}
        assert reset["cancellable"] is False

        reset_without_body = _submit(h, "/system/reset")
        assert reset_without_body["type"] == "system.reset"


def test_routes_without_sbx_are_503(tmp_path: Path) -> None:
    with Harness(tmp_path, no_sbx=True) as h:
        for path in ("/system/logout", "/system/update", "/system/reset"):
            response = h.http.post(f"{PREFIX}{path}", headers=STATE_HEADER_ONLY)
            assert response.status_code == 503, path
            assert response.json()["error"]["code"] == "system.no_sbx"


def test_logout_verify_fails_on_stale_diagnose_record(tmp_path: Path) -> None:
    """Настоящий режим на записях: команда успеха проходит, но diagnose записи
    всё ещё сообщает вход — шаг verify падает с `logout.failed`.

    Запись `diagnose.json` снята при действующем входе (проверка
    `authentication` — pass), поэтому после записи синтетического успеха
    `logout.json` подтверждить выход нельзя. Операция обязана дойти до
    терминала, а не повиснуть.
    """
    with Harness(tmp_path) as h:
        body = _submit(h, "/system/logout")
        done = h.wait_operation(body["id"])
        assert done["status"] == "failed"
        assert done["error"]["code"] == "logout.failed"
        assert [step["id"] for step in done["steps"]] == ["command", "verify"]


def test_update_operation_succeeds_on_records(tmp_path: Path) -> None:
    """Настоящий режим на записях: обновление проходит весь путь до версий.

    Запись версии сообщает работающий демон (проверка на подаче проходит),
    `daemon status` — running (шаг wait успешен сразу), версии — из записи
    `version.json`.
    """
    with Harness(tmp_path) as h:
        body = _submit(h, "/system/update")
        done = h.wait_operation(body["id"])
        assert done["status"] == "succeeded"
        assert [step["id"] for step in done["steps"]] == ["command", "wait", "verify"]
        verify = done["steps"][2]
        assert verify["detail"]["clientVersion"] == "v0.56.0"
        assert verify["detail"]["serverVersion"] == "v0.56.0"


def test_maintenance_operations_succeed_in_demo_without_cli(tmp_path: Path) -> None:
    """Демо-режим: операции завершаются успехом без вызова CLI (шаги на месте)."""
    with Harness(tmp_path, demo=True) as h:
        logout = _submit(h, "/system/logout")
        done = h.wait_operation(logout["id"])
        assert done["status"] == "succeeded"
        assert [step["id"] for step in done["steps"]] == ["command", "verify"]

        update = _submit(h, "/system/update")
        done = h.wait_operation(update["id"])
        assert done["status"] == "succeeded"
        assert [step["id"] for step in done["steps"]] == ["command", "wait", "verify"]

        reset = _submit(h, "/system/reset", json={"preserveSecrets": False})
        done = h.wait_operation(reset["id"])
        assert done["status"] == "succeeded"
        assert [step["id"] for step in done["steps"]] == ["command", "verify", "refresh"]
