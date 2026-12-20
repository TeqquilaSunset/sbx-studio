"""Контракт маршрутов проверки «что если», карточки правила и профилей управления.

``POST /network/check`` — 200 по записям, 400 на непонятной цели, 503 на сбое CLI
и без клиента; ``GET /network/rules/{id}`` — 200 по записи inspect и правилу из
записи списка, 404 на неизвестном правиле; ``GET /network/profiles`` — 200 (без
удалённого управления список пуст) и 503 без клиента.
"""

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
PORT = 8124
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
PATCH_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE}

ALLOWED_RULE_ID = "947762e6-3ce6-4bb5-88ec-6960d49b36f5"


def _app(tmp_path: Path, *, client: SbxApi | None, scenario: str | None = None) -> TestClient:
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


def _fake(scenario: str | None = None) -> FakeSbx:
    return FakeSbx(RecordStore(FIXTURES), scenario=scenario)


def test_check_contract_from_records(tmp_path: Path) -> None:
    """Ответы по записям: отказ неявным запретом, отказ http и разрешение правилом."""
    http = _app(tmp_path, client=_fake())
    response = http.post(
        "/api/v1/network/check",
        json={"kind": "network", "target": "api.openai.com"},
        headers=PATCH_HEADERS,
    )
    assert response.status_code == 200
    body = response.json()
    assert body["kind"] == "network"
    assert body["allowed"] is False
    assert body["denyKind"] == "implicit"
    assert body["context"] == "global"
    assert body["target"] == "api.openai.com:443"
    assert body["resourceValue"] == "api.openai.com:443"
    assert body["ruleId"] is None
    assert body["governanceActive"] is False

    http_check = http.post(
        "/api/v1/network/check",
        json={"kind": "http", "target": "https://api.openai.com/v1/models"},
        headers=PATCH_HEADERS,
    )
    assert http_check.status_code == 200
    http_body = http_check.json()
    assert http_body["kind"] == "http"
    assert http_body["method"] == "GET"
    assert http_body["target"] == "https://api.openai.com:443/v1/models"

    allowed = http.post(
        "/api/v1/network/check",
        json={"kind": "network", "target": "api.nuget.org", "sandbox": "dotnet10"},
        headers=PATCH_HEADERS,
    )
    assert allowed.status_code == 200
    allowed_body = allowed.json()
    assert allowed_body["allowed"] is True
    assert allowed_body["ruleId"] == ALLOWED_RULE_ID
    assert allowed_body["context"] == "sandbox:dotnet10"

    default_deny = http.post(
        "/api/v1/network/check",
        json={"kind": "network", "target": "fresh.example:8443"},
        headers=PATCH_HEADERS,
    )
    assert default_deny.status_code == 200
    deny_body = default_deny.json()
    assert deny_body["allowed"] is False
    assert deny_body["denyKind"] == "implicit"
    assert deny_body["target"] == "fresh.example:8443"


def test_check_invalid_target_is_400(tmp_path: Path) -> None:
    http = _app(tmp_path, client=_fake())
    response = http.post(
        "/api/v1/network/check",
        json={"kind": "network", "target": "a b"},
        headers=PATCH_HEADERS,
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "network.check_invalid"
    assert response.json()["error"]["params"]["reason"] == "chars"


def test_check_cli_failure_is_503(tmp_path: Path) -> None:
    """Сбой команды (сценарий exit-125) — 503 network.check_failed."""
    http = _app(tmp_path, client=_fake("exit-125"))
    response = http.post(
        "/api/v1/network/check",
        json={"kind": "network", "target": "api.openai.com"},
        headers=PATCH_HEADERS,
    )
    assert response.status_code == 503
    body = response.json()["error"]
    assert body["code"] == "network.check_failed"
    assert body["params"]["exitCode"] == 125


def test_check_without_client_is_503(tmp_path: Path) -> None:
    http = _app(tmp_path, client=None)
    response = http.post(
        "/api/v1/network/check",
        json={"kind": "network", "target": "api.openai.com"},
        headers=PATCH_HEADERS,
    )
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "system.no_sbx"


def test_rule_detail_contract_from_record(tmp_path: Path) -> None:
    http = _app(tmp_path, client=_fake())
    response = http.get(f"/api/v1/network/rules/{ALLOWED_RULE_ID}")
    assert response.status_code == 200
    body = response.json()
    assert body["id"] == ALLOWED_RULE_ID
    assert body["policyId"] == "46f44c28-2b7d-4bc6-bd3c-42f0c5f44cbd"
    assert body["policyName"] == "46f44c28-2b7d-4bc6-bd3c-42f0c5f44cbd"
    assert body["scope"] == "sandbox:dotnet10"
    assert body["resourceType"] == "network"
    assert body["decision"] == "allow"
    assert body["resources"] == ["api.nuget.org:443"]
    assert body["source"] == "local"
    assert body["createdVia"] == "added"
    assert body["editable"] is True
    assert body["note"] is None
    assert body["removeCommand"] == (
        f"sbx policy rm network --id {ALLOWED_RULE_ID} --sandbox dotnet10"
    )


def test_rule_detail_from_policy_ls_record(tmp_path: Path) -> None:
    """Правило без отдельной записи inspect: карточка из записи policy-ls.json."""
    http = _app(tmp_path, client=_fake())
    response = http.get("/api/v1/network/rules/ce4e494a-80c0-46b7-a7c6-52c1da45530e")
    assert response.status_code == 200
    body = response.json()
    assert body["id"] == "ce4e494a-80c0-46b7-a7c6-52c1da45530e"
    assert body["resources"] == ["pypi.org:443"]
    assert body["removeCommand"] is None


def test_rule_detail_immutable_has_note(tmp_path: Path) -> None:
    http = _app(tmp_path, client=_fake())
    response = http.get("/api/v1/network/rules/1cf7ba9e-abc6-41e5-8d80-128099a5c6bc")
    assert response.status_code == 200
    body = response.json()
    assert body["editable"] is False
    assert body["note"] == "network.rule_immutable"
    assert body["source"] == "kit"


def test_rule_detail_unknown_is_404(tmp_path: Path) -> None:
    http = _app(tmp_path, client=_fake())
    response = http.get("/api/v1/network/rules/no-such-rule")
    assert response.status_code == 404
    body = response.json()["error"]
    assert body["code"] == "network.rule_not_found"
    assert body["params"]["ruleId"] == "no-such-rule"


def test_rule_detail_without_client_is_503(tmp_path: Path) -> None:
    http = _app(tmp_path, client=None)
    response = http.get("/api/v1/network/rules/whatever")
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "system.no_sbx"


def test_profiles_contract_from_record(tmp_path: Path) -> None:
    http = _app(tmp_path, client=_fake())
    response = http.get("/api/v1/network/profiles")
    assert response.status_code == 200
    assert response.json() == {"profiles": [], "rulesUnavailable": False}


def test_profiles_without_client_is_503(tmp_path: Path) -> None:
    http = _app(tmp_path, client=None)
    response = http.get("/api/v1/network/profiles")
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "system.no_sbx"
