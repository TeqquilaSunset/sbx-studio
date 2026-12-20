"""Контракт маршрутов сети: хосты, правила, журнал, политика, заголовок изменений."""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter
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
from sbx_studio.app.network_part import build_network_part
from sbx_studio.app.state import AppState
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
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
PATCH_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE}


def _app(tmp_path: Path, *, client: SbxApi | None) -> TestClient:
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    settings = SettingsStore(data_dir / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib")
    engine = OperationEngine(
        EventBus(),
        OperationLogs(data_dir),
        OperationHistory(data_dir),
        SecretScrubber(),
    )
    health = (
        HealthService(
            HealthDeps(
                library=library,
                data_dir=data_dir,
                client=client,
                disk_usage=lambda _path: (10, 1, 8),
                which=lambda _name: None,
            )
        )
        if client is not None
        else None
    )
    part = build_network_part(
        client=client,
        engine=engine,
        library=library,
        settings=settings,
        health=health,
    )
    versioned = APIRouter()
    versioned.include_router(part.router, prefix="/api/v1")
    state = AppState(
        version="0.1.0.dev0",
        config=AppConfig.create(data_dir=data_dir),
        settings=settings,
        auth=AuthService(BOOTSTRAP, scrubber=SecretScrubber()),
        scrubber=SecretScrubber(),
        policy=SecurityPolicy(port=PORT),
        port=PORT,
        started_at=utcnow(),
        webui_dir=data_dir / "webui",
    )
    app = create_app(state, extra_routers=[versioned])
    http = TestClient(app, base_url=f"http://127.0.0.1:{PORT}")
    ticket = http.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    session = http.post(
        "/api/v1/auth/session",
        json={"ticket": ticket},
        headers={STATE_HEADER: STATE_HEADER_VALUE},
    )
    assert session.status_code == 204
    return http


def _fake() -> FakeSbx:
    return FakeSbx(RecordStore(FIXTURES))


def test_image_hosts_contract(tmp_path: Path) -> None:
    http = _app(tmp_path, client=_fake())
    response = http.get("/api/v1/images/opencode/hosts")
    assert response.status_code == 200
    body = response.json()
    assert [item["host"] for item in body] == [
        "*.models.dev:443",
        "*.opencode.ai:443",
        "models.dev:443",
        "opencode.ai:443",
    ]
    assert all(set(item) == {"host", "source", "ref"} for item in body)
    assert all(item["source"] == "group" and item["ref"] == "opencode" for item in body)


def test_missing_image_hosts_is_404(tmp_path: Path) -> None:
    http = _app(tmp_path, client=_fake())
    response = http.get("/api/v1/images/ghost/hosts")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "file.not_found"


def test_sandbox_rules_contract_from_record(tmp_path: Path) -> None:
    http = _app(tmp_path, client=_fake())
    response = http.get("/api/v1/sandboxes/dotnet10/rules")
    assert response.status_code == 200
    body = response.json()
    assert len(body) >= 30
    first = body[0]
    # FR-NET-12: http-поля перечислены всегда, у сетевого правила они пусты.
    assert set(first) == {
        "id",
        "decision",
        "resources",
        "source",
        "editable",
        "note",
        "resourceType",
        "httpMethod",
        "httpPath",
        "httpQuery",
    }
    assert first["decision"] == "allow"
    assert first["source"] == "local"
    assert first["editable"] is True
    assert first["note"] is None
    assert first["resourceType"] == "network"
    assert first["httpMethod"] is None
    assert first["httpQuery"] == []


def test_rule_mutations_require_state_header(tmp_path: Path) -> None:
    http = _app(tmp_path, client=_fake())
    create_headers = {"Content-Type": "application/json"}
    refused = http.post(
        "/api/v1/sandboxes/dotnet10/rules",
        json={"decision": "allow", "resources": ["example.com:443"]},
        headers=create_headers,
    )
    assert refused.status_code == 403
    assert refused.json()["error"]["code"] == "auth.state_header_required"
    refused_delete = http.delete("/api/v1/sandboxes/dotnet10/rules/rule-1")
    assert refused_delete.status_code == 403
    assert refused_delete.json()["error"]["code"] == "auth.state_header_required"

    allowed = http.post(
        "/api/v1/sandboxes/dotnet10/rules",
        json={"decision": "allow", "resources": ["example.com:443"]},
        headers=PATCH_HEADERS,
    )
    assert allowed.status_code == 202
    operation = allowed.json()
    assert operation["type"] == "policy.rule"
    assert operation["object"] == "dotnet10"
    assert operation["queueClass"] == "sandbox:dotnet10"

    removed = http.delete("/api/v1/sandboxes/dotnet10/rules/rule-1", headers=PATCH_HEADERS)
    assert removed.status_code == 202
    assert removed.json()["type"] == "policy.rule.remove"


def test_rule_create_validates_body(tmp_path: Path) -> None:
    http = _app(tmp_path, client=_fake())
    response = http.post(
        "/api/v1/sandboxes/dotnet10/rules",
        json={"decision": "allow", "resources": [" "]},
        headers=PATCH_HEADERS,
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "request.invalid"


def test_network_log_contract_and_hidden_hosts(tmp_path: Path) -> None:
    http = _app(tmp_path, client=_fake())
    response = http.get("/api/v1/network/log")
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"allowed", "blocked", "hiddenCount"}
    assert isinstance(body["hiddenCount"], int)

    patched = http.patch(
        "/api/v1/settings",
        json={"hiddenHosts": ["example.com"]},
        headers=PATCH_HEADERS,
    )
    assert patched.status_code == 200
    filtered = http.get(
        "/api/v1/network/log",
        params={"sandbox": "dotnet10", "limit": 50, "showHidden": "true"},
    )
    assert filtered.status_code == 200
    hidden_only = http.get("/api/v1/network/log", params={"showHidden": "false"})
    assert hidden_only.status_code == 200
    assert hidden_only.json()["hiddenCount"] >= filtered.json()["hiddenCount"]


def test_global_policy_from_diagnose(tmp_path: Path) -> None:
    http = _app(tmp_path, client=_fake())
    response = http.get("/api/v1/network/policy")
    assert response.status_code == 200
    assert response.json() == {"mode": "deny-all", "source": "diagnose"}


def test_network_routes_without_client_are_503(tmp_path: Path) -> None:
    http = _app(tmp_path, client=None)
    get_paths = (
        "/api/v1/sandboxes/dotnet10/rules",
        "/api/v1/network/log",
        "/api/v1/network/policy",
    )
    for path in get_paths:
        response = http.get(path)
        assert response.status_code == 503, path
        assert response.json()["error"]["code"] == "system.no_sbx"
    post = http.post(
        "/api/v1/sandboxes/dotnet10/rules",
        json={"decision": "allow", "resources": ["example.com"]},
        headers=PATCH_HEADERS,
    )
    assert post.status_code == 503
    delete = http.delete("/api/v1/sandboxes/dotnet10/rules/rule-1", headers=PATCH_HEADERS)
    assert delete.status_code == 503


def test_image_hosts_work_without_sbx_client(tmp_path: Path) -> None:
    """Хосты образа считаются из библиотеки и каталога, без команд CLI (FR-GEN-10)."""
    http = _app(tmp_path, client=None)
    response = http.get("/api/v1/images/opencode/hosts")
    assert response.status_code == 200
    assert [item["host"] for item in response.json()] == [
        "*.models.dev:443",
        "*.opencode.ai:443",
        "models.dev:443",
        "opencode.ai:443",
    ]
