"""Контракт маршрута `/api/v1/system/daemon`: 202 и операция, 503 без sbx, демо.

Маршрут живёт в постоянном роутере `api/system.py`; службу управления демоном
корень композиции кладёт в `state.daemon_control` — оснастка делает то же.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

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
from sbx_studio.diagnostics.daemon import DaemonService
from sbx_studio.diagnostics.health import HealthDeps, HealthService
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
    """Каркас API со службой управления демоном на подделке или без `sbx`."""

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
        self.state.daemon_control = daemon
        self.http = TestClient(
            create_app(self.state),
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


def test_daemon_route_submits_operation_of_right_type(tmp_path: Path) -> None:
    """202 и операция `system.daemon.<action>` в очереди настроек, с кодом заголовка."""
    with Harness(tmp_path) as h:
        for action in ("start", "restart", "stop"):
            response = h.http.post(
                f"{PREFIX}/system/daemon",
                json={"action": action},
                headers=STATE_HEADER_ONLY,
            )
            assert response.status_code == 202, action
            body = response.json()
            assert body["type"] == f"system.daemon.{action}"
            assert body["queueClass"] == "settings"
            assert body["title"] == {
                "code": f"op.system.daemon.{action}",
                "params": {},
            }
            assert body["cancellable"] is True


def test_daemon_route_unknown_action_is_rejected(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/system/daemon",
            json={"action": "pause"},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 400


def test_daemon_route_without_sbx_is_503(tmp_path: Path) -> None:
    with Harness(tmp_path, no_sbx=True) as h:
        response = h.http.post(
            f"{PREFIX}/system/daemon",
            json={"action": "start"},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"


def test_daemon_operation_fails_without_record_in_real_mode(tmp_path: Path) -> None:
    """Настоящий режим без записей: операция доходит до терминала с кодом CLI-сбоя.

    Записей `daemon start` в демо-наборе нет, поэтому подделка отвечает
    `sbx.demo_no_record` — операция обязана завершиться кодом `daemon.start_failed`,
    а не повиснуть.
    """
    with Harness(tmp_path) as h:
        body = h.http.post(
            f"{PREFIX}/system/daemon",
            json={"action": "start"},
            headers=STATE_HEADER_ONLY,
        ).json()
        done = h.wait_operation(body["id"])
        assert done["status"] == "failed"
        assert done["error"]["code"] == "daemon.start_failed"
        assert [step["id"] for step in done["steps"]] == ["command"]


def test_daemon_operation_succeeds_in_demo_without_cli(tmp_path: Path) -> None:
    """Демо-режим: операция завершается успехом без вызова CLI (шаги на месте)."""
    with Harness(tmp_path, demo=True) as h:
        body = h.http.post(
            f"{PREFIX}/system/daemon",
            json={"action": "start"},
            headers=STATE_HEADER_ONLY,
        ).json()
        done = h.wait_operation(body["id"])
        assert done["status"] == "succeeded"
        assert [step["id"] for step in done["steps"]] == ["command", "wait", "verify"]


def test_settings_patch_updates_daemon_auto_start(tmp_path: Path) -> None:
    """Настройка `daemonAutoStart` меняется маршрутом настроек и переживает перечтение."""
    with Harness(tmp_path) as h:
        patched = h.http.patch(
            f"{PREFIX}/settings",
            json={"daemonAutoStart": False},
            headers=STATE_HEADER_ONLY,
        )
        assert patched.status_code == 200
        assert patched.json()["daemonAutoStart"] is False

        read = h.http.get(f"{PREFIX}/settings", headers=STATE_HEADER_ONLY).json()
        assert read["daemonAutoStart"] is False
