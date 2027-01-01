"""Контракт маршрутов «Доктора»: модели ответов, заголовок POST, коды ошибок.

Приложение собирается целиком (create_app с промежуточными обработчиками):
сеанс выдаётся билетом, как в настоящем запуске. Клиент — FakeSbx на записях
репозитория, сетевые пробы отключены (герметичность, CH-11).
"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.diagnostics import build_diagnostics_router
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.library.service import LibraryService
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"
BOOTSTRAP = "b" * 43
PORT = 8123
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


def _service(tmp_path: Path, *, with_client: bool) -> HealthService:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib")
    deps = HealthDeps(
        library=library,
        data_dir=tmp_path,
        client=FakeSbx(RecordStore(FIXTURES)) if with_client else None,
        disk_usage=lambda _path: (10, 1, 21 * 1024**3),
        which=(lambda _name: "C:/tools/sbx.exe") if with_client else (lambda _name: None),
    )
    return HealthService(deps)


def _client(tmp_path: Path, *, with_client: bool = True) -> TestClient:
    service = _service(tmp_path, with_client=with_client)
    versioned = APIRouter()
    versioned.include_router(build_diagnostics_router(service), prefix="/api/v1")
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    state = AppState(
        version="0.1.0.dev0",
        config=AppConfig.create(data_dir=data_dir),
        settings=SettingsStore(data_dir / "settings.json"),
        auth=AuthService(BOOTSTRAP, scrubber=SecretScrubber()),
        scrubber=SecretScrubber(),
        policy=SecurityPolicy(port=PORT),
        port=PORT,
        started_at=utcnow(),
        webui_dir=data_dir / "webui",
    )
    app = create_app(state, extra_routers=[versioned])
    client = TestClient(app, base_url=f"http://127.0.0.1:{PORT}")
    ticket = client.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    session = client.post(
        "/api/v1/auth/session", json={"ticket": ticket}, headers={STATE_HEADER: STATE_HEADER_VALUE}
    )
    assert session.status_code == 204
    return client


def test_health_model_and_check_ids(tmp_path: Path) -> None:
    client = _client(tmp_path)
    response = client.get("/api/v1/system/health")
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"checkedAt", "cached", "sbx", "checks", "summary"}
    assert body["cached"] is False
    assert body["sbx"]["found"] is True
    assert body["sbx"]["clientVersion"] == "v0.56.0"
    assert body["sbx"]["verifiedRange"] == "0.55.2-0.57.0"
    ids = [check["id"] for check in body["checks"]]
    # строки log_level (T-3.6.4) и company-profile (T-3.14.18) добавлены в конец
    assert len(ids) == 23
    assert ids[0] == "sbx-path" and ids[-2:] == ["log_level", "company-profile"]
    row = body["checks"][0]
    assert set(row) == {"id", "status", "detail", "problem", "action", "diagnoseId"}
    assert set(row["detail"]) == {"code", "params"}
    summary = body["summary"]
    assert set(summary) == {"ok", "warn", "fail", "unknown", "skipped"}
    counted = (
        summary["ok"] + summary["warn"] + summary["fail"] + summary["unknown"] + summary["skipped"]
    )
    assert counted == len(body["checks"])


def test_health_cache_flag_on_second_read(tmp_path: Path) -> None:
    client = _client(tmp_path)
    assert client.get("/api/v1/system/health").json()["cached"] is False
    assert client.get("/api/v1/system/health").json()["cached"] is True


def test_refresh_requires_state_header(tmp_path: Path) -> None:
    client = _client(tmp_path)
    refused = client.post("/api/v1/system/health/refresh")
    assert refused.status_code == 403
    assert refused.json()["error"]["code"] == "auth.state_header_required"
    allowed = client.post(
        "/api/v1/system/health/refresh", headers={STATE_HEADER: STATE_HEADER_VALUE}
    )
    assert allowed.status_code == 200
    assert allowed.json()["cached"] is False


def test_diagnose_report_matches_fixture(tmp_path: Path) -> None:
    client = _client(tmp_path)
    response = client.get("/api/v1/system/diagnose")
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"checks", "summary", "checkedAt"}
    assert len(body["checks"]) == 21
    first = body["checks"][0]
    assert set(first) == {"id", "name", "status", "message", "detail", "hint"}
    assert first["id"] == "cli-binary"
    assert first["name"] == "CLI binary"
    assert body["summary"] == {"pass": 18, "warn": 0, "fail": 0, "skip": 3}
    # FR-DIA-02: итог совпадает с числом проверок JSON-отчёта.
    counted = body["summary"]["pass"] + body["summary"]["warn"]
    counted += body["summary"]["fail"] + body["summary"]["skip"]
    assert counted == len(body["checks"])


def test_daemon_log_tail_contract(tmp_path: Path) -> None:
    client = _client(tmp_path)
    response = client.get("/api/v1/system/daemon-logs", params={"maxLines": 5})
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"lines", "firstLine", "truncated"}
    assert [line["n"] for line in body["lines"]] == [1, 2, 3, 4, 5]
    assert body["firstLine"] == 1
    assert body["truncated"] is True
    assert set(body["lines"][0]) == {"n", "text"}


def test_daemon_log_tail_clamped_to_limit(tmp_path: Path) -> None:
    client = _client(tmp_path)
    response = client.get("/api/v1/system/daemon-logs", params={"maxLines": 500_000})
    assert response.status_code == 200
    body = response.json()
    assert len(body["lines"]) == 20  # записанный хвост: 20 строк
    assert body["truncated"] is False


def test_unavailable_without_client(tmp_path: Path) -> None:
    client = _client(tmp_path, with_client=False)
    diagnose = client.get("/api/v1/system/diagnose")
    assert diagnose.status_code == 503
    assert diagnose.json()["error"]["code"] == "diagnose.unavailable"
    tail = client.get("/api/v1/system/daemon-logs")
    assert tail.status_code == 503
    assert tail.json()["error"]["code"] == "daemon_logs.unavailable"
    # Состояние окружения открывается и без sbx (FR-GEN-10, 6.7).
    health = client.get("/api/v1/system/health")
    assert health.status_code == 200
    assert health.json()["sbx"] is None


def test_unknown_api_path_is_error_envelope(tmp_path: Path) -> None:
    client = _client(tmp_path)
    response = client.get("/api/v1/system/health/nothing")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "request.not_found"
