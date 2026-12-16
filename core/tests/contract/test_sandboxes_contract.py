"""Контракт маршрутов песочниц: модели ответов, коды ошибок, чтение без заголовка.

Приложение собрано целиком (create_app с проверкой сеанса); клиент — FakeSbx
на записях репозитория. Отсутствие песочницы проверяется на записи с выводом
настоящего CLI «sandbox ... not found».
"""

from __future__ import annotations

import json
from pathlib import Path

from fastapi import APIRouter
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.sandboxes import build_sandboxes_router, sandbox_summaries_json
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import FAKE_STDERR_EXIT_125
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"
BOOTSTRAP = "b" * 43
PORT = 8123
STATE_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}


def _client(tmp_path: Path, *, client: SbxApi | None = None) -> TestClient:
    versioned = APIRouter()
    versioned.include_router(build_sandboxes_router(client), prefix="/api/v1")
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
    http = TestClient(app, base_url=f"http://127.0.0.1:{PORT}")
    ticket = http.post("/api/v1/auth/tickets", headers=STATE_HEADERS).json()["ticket"]
    session = http.post(
        "/api/v1/auth/session", json={"ticket": ticket}, headers={STATE_HEADER: STATE_HEADER_VALUE}
    )
    assert session.status_code == 204
    return http


def _fake() -> FakeSbx:
    return FakeSbx(RecordStore(FIXTURES))


def test_list_sandboxes_contract_from_record(tmp_path: Path) -> None:
    http = _client(tmp_path, client=_fake())
    response = http.get("/api/v1/sandboxes")
    assert response.status_code == 200
    body = response.json()
    assert [item["name"] for item in body] == ["dotnet10", "sbx-kit-builder"]
    first = body[0]
    assert set(first) == {
        "name",
        "id",
        "agent",
        "status",
        "lastUsedAt",
        "mounts",
        "workspaces",
        "createdAt",
        "detached",
        "cpus",
        "memory",
        "memoryMib",
    }
    assert first["status"] == "stopped"
    assert first["agent"] == "shell"
    assert first["lastUsedAt"].startswith("2026-")
    assert first["createdAt"].startswith("2026-")
    assert body[1]["memoryMib"] == 8192
    # Событие опроса публикует ту же форму, что ответ списка
    assert sandbox_summaries_json(_fake().list_sandboxes()) == body


def test_inspect_and_ports_contract_from_records(tmp_path: Path) -> None:
    http = _client(tmp_path, client=_fake())
    info = http.get("/api/v1/sandboxes/dotnet10")
    assert info.status_code == 200
    body = info.json()
    assert body["name"] == "dotnet10"
    assert body["image"] == "sandbox-kit-assembled:f077195d569e4632"
    assert body["createdAt"].startswith("2026-")
    assert body["effectiveWorkingDir"].endswith("dotnet10")
    assert set(body["hostMounts"][0]) == {"containerTarget", "hostPath", "readOnly"}

    # Песочницы нет в записях заглушки (демо-режим): 404, а не сбой окружения.
    missing = http.get("/api/v1/sandboxes/no-such-sandbox")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "sandbox.not_found"
    assert http.get("/api/v1/sandboxes/no-such-sandbox/ports").status_code == 404

    ports = http.get("/api/v1/sandboxes/dotnet10/ports")
    assert ports.status_code == 200
    assert ports.json() == [
        {
            "hostIp": "127.0.0.1",
            "hostPort": 4096,
            "sandboxPort": 4096,
            "protocol": "tcp4",
            "inactive": True,
        }
    ]


def test_missing_sandbox_is_404_with_code(tmp_path: Path) -> None:
    records = tmp_path / "records"
    records.mkdir()
    (records / "inspect-ghost.json").write_text(
        json.dumps(
            {
                "tool": "sbx",
                "version": "v0.56.0",
                "args": ["inspect", "ghost", "--format", "json"],
                "exitCode": 125,
                "durationMs": 100,
                "stdout": "",
                "stderr": "error: sandbox 'ghost' not found\n",
                "recordedAt": "2026-12-14T16:00:00Z",
                "redactions": [],
            },
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    http = _client(tmp_path, client=FakeSbx(RecordStore(records)))
    response = http.get("/api/v1/sandboxes/ghost")
    assert response.status_code == 404
    error = response.json()["error"]
    assert error["code"] == "sandbox.not_found"
    assert error["params"]["name"] == "ghost"
    assert "error: sandbox 'ghost' not found" in error["output"]
    assert error["hints"] == ["cli.sandbox_not_found.action"]
    assert error["details"][0]["code"] == "cli.sandbox_not_found.cause"
    assert error["details"][0]["params"] == {"name": "ghost"}


def test_cli_failure_reaches_api_error_body(tmp_path: Path) -> None:
    http = _client(tmp_path, client=FakeSbx(RecordStore(FIXTURES), scenario="exit-125"))
    response = http.get("/api/v1/sandboxes")
    assert response.status_code == 409
    error = response.json()["error"]
    assert error["code"] == "sbx.command_failed"
    assert error["params"]["exitCode"] == 125
    assert error["output"] == FAKE_STDERR_EXIT_125
    assert error["details"][0]["code"] == "cli.daemon_unavailable.cause"
    assert error["hints"] == ["cli.daemon_unavailable.action"]


def test_sandboxes_without_client_are_503(tmp_path: Path) -> None:
    http = _client(tmp_path, client=None)
    for path in (
        "/api/v1/sandboxes",
        "/api/v1/sandboxes/dotnet10",
        "/api/v1/sandboxes/dotnet10/ports",
    ):
        response = http.get(path)
        assert response.status_code == 503, path
        assert response.json()["error"]["code"] == "system.no_sbx"


def test_read_routes_need_no_state_header(tmp_path: Path) -> None:
    http = _client(tmp_path, client=_fake())
    response = http.get("/api/v1/sandboxes", headers={})
    assert response.status_code == 200
