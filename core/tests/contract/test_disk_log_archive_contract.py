"""Контракт маршрутов места, скорости, уровня журнала и архива (T-3.6.2…T-3.6.4, T-3.6.7).

Службы кладёт в состояние тест: на подделке из записей, без `sbx` и в демо-режиме.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.archive import router as archive_router
from sbx_studio.api.disk import router as disk_care_router
from sbx_studio.api.log_level import router as log_level_router
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.diagnostics.archive import ArchiveService
from sbx_studio.diagnostics.disk import DiskService
from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.diagnostics.log_level import LogLevelService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.platform.disk import SpeedProbe
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"
BOOTSTRAP = "b" * 43
PORT = 8127
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


class Harness:
    """Каркас API со службами места, уровня журнала и архива."""

    def __init__(self, tmp_path: Path, *, no_sbx: bool = False, demo: bool = False) -> None:
        self.data_dir = tmp_path / "data"
        (self.data_dir / "logs").mkdir(parents=True, exist_ok=True)
        (self.data_dir / "logs" / "app.log").write_text("app log line\n", encoding="utf-8")
        (self.data_dir / "settings.json").write_text('{"demo": false}\n', encoding="utf-8")
        self.downloads = tmp_path / "downloads"
        self.downloads.mkdir(parents=True, exist_ok=True)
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
        demo_mode = self.state.demo
        self.state.disk_care = DiskService(
            client=self.client,
            engine=self.engine,
            health=self.health,
            data_dir=self.data_dir,
            demo=demo_mode,
            volume_space_of=lambda _path: (10 * 1024**3, 100 * 1024**3),
            probe=lambda _dir: SpeedProbe(bytes_written=32 * 1024 * 1024, elapsed_sec=1.0),
        )
        self.state.log_level_control = LogLevelService(
            client=self.client, engine=self.engine, health=self.health, demo=demo_mode
        )
        self.state.archive_service = ArchiveService(
            client=self.client,
            engine=self.engine,
            health=self.health,
            data_dir=self.data_dir,
            app_version="0.1.0.dev0",
            scrubber=scrubber,
            demo=demo_mode,
            downloads=lambda: self.downloads,
            writable=lambda _path: True,
        )
        # Роутеры подключает корень композиции с префиксом /api/v1; в каркасе —
        # обёртка с тем же префиксом.
        versioned = APIRouter(prefix="/api/v1")
        for router in (disk_care_router, log_level_router, archive_router):
            versioned.include_router(router)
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


def _no_service(tmp_path: Path) -> Harness:
    """Каркас без служб: слоты состояния не заполнены."""
    harness = Harness.__new__(Harness)
    Harness.__init__(harness, tmp_path)
    harness.state.disk_care = None
    harness.state.log_level_control = None
    harness.state.archive_service = None
    return harness


# --- место, очистка, скорость -------------------------------------------------


def test_disk_usage_reads_record(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.get(f"{PREFIX}/system/disk-usage", headers=STATE_HEADER_ONLY)
        assert response.status_code == 200
        body = response.json()
        assert body["checkedAt"]
        summary_types = {item["type"] for item in body["summaries"]}
        assert "Kit Registry Cache" in summary_types
        assert body["volume"] is not None
        assert body["volume"]["freeBytes"] == 10 * 1024**3


def test_disk_routes_without_service_are_503(tmp_path: Path) -> None:
    with _no_service(tmp_path) as h:
        for path in ("/system/disk-usage", "/system/disk-cleanup/preview"):
            response = h.http.get(f"{PREFIX}{path}", headers=STATE_HEADER_ONLY)
            assert response.status_code == 503, path
            assert response.json()["error"]["code"] == "system.no_sbx"


def test_cleanup_preview_reads_record_with_kinds(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.get(f"{PREFIX}/system/disk-cleanup/preview", headers=STATE_HEADER_ONLY)
        assert response.status_code == 200
        body = response.json()
        kinds = {item["name"]: item["kind"] for item in body["candidates"]}
        assert kinds["sbx-kit-builder"] == "kit_builder"
        assert kinds["dotnet10"] == "regular"
        assert body["skippedUnknownStop"] == 0


def test_cleanup_empty_candidates_is_400(tmp_path: Path) -> None:
    """Пустой перечень отвергается проверкой запроса (модель: минимум один элемент)."""
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/system/disk-cleanup",
            json={"candidates": []},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 400
        assert response.json()["error"]["code"] == "request.invalid"


def test_cleanup_submits_operation_of_right_type(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/system/disk-cleanup",
            # Полный перечень из записи: частичный перечень дал бы preview_changed.
            json={"candidates": ["dotnet10", "sbx-kit-builder"]},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "system.disk_cleanup"
        assert body["queueClass"] == "settings"
        assert body["title"] == {"code": "op.system.disk_cleanup", "params": {}}
        # На статических записях сухая прогонка после --force не меняется:
        # операция доходит до шага verify и честно отказывает.
        done = h.wait_operation(body["id"])
        assert done["status"] == "failed"
        assert done["error"]["code"] == "cleanup.failed"
        assert [step["id"] for step in done["steps"]] == ["preview", "command", "verify"]


def test_disk_speed_in_demo_uses_data_dir(tmp_path: Path) -> None:
    """Демо-режим: путь из записи не существует — проба идёт в каталоге данных."""
    with Harness(tmp_path, demo=True) as h:
        response = h.http.post(f"{PREFIX}/system/disk-speed", headers=STATE_HEADER_ONLY)
        assert response.status_code == 200
        body = response.json()
        assert body["bytesPerSecond"] == 32 * 1024 * 1024
        assert body["verdict"] == "flowing"
        assert body["thresholdBytesPerSecond"] == 1024 * 1024


# --- уровень журнала демона ---------------------------------------------------


def test_log_level_reads_record(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.get(f"{PREFIX}/system/log-level", headers=STATE_HEADER_ONLY)
        assert response.status_code == 200
        body = response.json()
        assert body["general"] == "info"
        assert body["proxy"] == "info"


def test_log_level_without_service_is_503(tmp_path: Path) -> None:
    with _no_service(tmp_path) as h:
        response = h.http.get(f"{PREFIX}/system/log-level", headers=STATE_HEADER_ONLY)
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"


def test_log_level_put_submits_operation(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.put(
            f"{PREFIX}/system/log-level",
            json={"target": "general", "level": "info"},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "system.log_level"
        assert body["title"] == {
            "code": "op.system.log_level",
            "params": {"target": "general", "level": "info"},
        }
        # Синтетическая запись команды (general info) и записи чтения: успех.
        done = h.wait_operation(body["id"])
        assert done["status"] == "succeeded"
        assert [step["id"] for step in done["steps"]] == ["command", "verify"]
        verify = done["steps"][1]
        assert verify["detail"] == {"general": "info", "proxy": "info"}


def test_log_level_put_rejects_bad_shape(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        for payload in (
            {"target": "general", "level": "INFO"},
            {"target": "general", "level": "debug!"},
            {"target": "elsewhere", "level": "info"},
        ):
            response = h.http.put(
                f"{PREFIX}/system/log-level", json=payload, headers=STATE_HEADER_ONLY
            )
            assert response.status_code == 400, payload


# --- диагностический архив ----------------------------------------------------


def test_archive_plan_reads_harness(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.get(f"{PREFIX}/system/diagnostics-archive", headers=STATE_HEADER_ONLY)
        assert response.status_code == 200
        body = response.json()
        ids = [entry["id"] for entry in body["entries"]]
        assert ids == [
            "app_log",
            "app_settings",
            "doctor",
            "daemon_log",
            "diagnose",
            "sbx_settings",
            "environment",
        ]
        by_id = {entry["id"]: entry for entry in body["entries"]}
        # На записях демона «работает»: журнал демона и diagnose доступны.
        assert by_id["daemon_log"]["available"] is True
        assert by_id["app_log"]["available"] is True
        assert body["defaultDestination"]


def test_archive_without_service_is_503(tmp_path: Path) -> None:
    with _no_service(tmp_path) as h:
        response = h.http.get(f"{PREFIX}/system/diagnostics-archive", headers=STATE_HEADER_ONLY)
        assert response.status_code == 503


def test_archive_invalid_destination_is_400_with_reason(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/system/diagnostics-archive",
            json={"destination": "relative/path", "entries": ["environment"]},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 400
        error = response.json()["error"]
        assert error["code"] == "archive.destination_invalid"
        assert error["params"]["reason"] == "not_absolute"


def test_archive_empty_entries_is_400(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/system/diagnostics-archive",
            json={"destination": str(tmp_path), "entries": []},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 400


def test_archive_export_writes_zip(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        response = h.http.post(
            f"{PREFIX}/system/diagnostics-archive",
            json={
                "destination": str(h.downloads),
                "entries": ["app_log", "app_settings", "environment"],
            },
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "system.diagnostics_export"
        done = h.wait_operation(body["id"])
        assert done["status"] == "succeeded"
        write = done["steps"][2]
        path = Path(write["detail"]["path"])
        assert path.parent == h.downloads
        assert path.is_file() and path.stat().st_size == write["detail"]["sizeBytes"]
        assert write["detail"]["files"] >= 3
        assert path.name.startswith("sbx-studio-diagnostics-")


def test_archive_export_in_demo_masks_home(tmp_path: Path) -> None:
    """Демо-режим: архив собирается целиком, домашний каталог из записи скрыт."""
    with Harness(tmp_path, demo=True) as h:
        response = h.http.post(
            f"{PREFIX}/system/diagnostics-archive",
            json={"destination": str(h.downloads), "entries": ["app_settings", "environment"]},
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 202
        done = h.wait_operation(response.json()["id"])
        assert done["status"] == "succeeded"
        path = Path(done["steps"][2]["detail"]["path"])
        with path.open("rb") as raw:
            import zipfile

            with zipfile.ZipFile(raw) as archive:
                text = archive.read("app-settings.json").decode("utf-8")
        assert "demo" in text
