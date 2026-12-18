"""Контрактные тесты маршрутов истории сборок (T-3.5.4, FR-IMG-18)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, cast

from fastapi import APIRouter
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.builds import build_builds_router
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.pipeline.history import BuildHistoryService
from sbx_studio.platform.builder import BuilderManager
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
REF = "a" * 24
SECOND_REF = "c" * 24
OTHER_REF = "b" * 24
HOME = Path.home()


class FakeBuilder:
    """Подделка BuilderManager для маршрутов истории."""

    def __init__(self) -> None:
        self.errors: dict[str, Exception] = {}
        self.removed: list[str] = []

    def history_ls(self) -> list[dict[str, Any]]:
        self._raise("ls")
        return [{"ref": REF}, {"ref": SECOND_REF}]

    def history_inspect(self, ref: str) -> dict[str, Any]:
        self._raise("inspect")
        if ref not in (REF, SECOND_REF):
            raise CodeError(
                ErrorBody(
                    code="builder.inspect_failed",
                    params={"exitCode": 1, "reason": "not_found"},
                )
            )
        return {
            "Name": "kit/kit.yaml",
            "Ref": ref,
            "Context": str(HOME / "data" / ".studio" / "images" / "demo" / "kit"),
            "Platform": "linux/amd64",
            "StartedAt": "2026-12-15T10:00:00Z",
            "CompletedAt": "2026-12-15T10:00:14.7Z",
            "Duration": 14_700_000_000,
            "Status": "Completed",
            "NumCompletedSteps": 17,
            "NumTotalSteps": 17,
            "NumCachedSteps": 5,
            "Materials": [],
            "Attachments": [],
        }

    def history_logs(self, ref: str) -> str:
        self._raise("logs")
        return f"build log {HOME}\\project for {ref}\n"

    def history_trace(self, ref: str) -> str:
        self._raise("trace")
        return json.dumps({"resourceSpans": [], "record": ref, "path": str(HOME / "x")})

    def history_export(self, ref: str, output: Path) -> None:
        self._raise("export")
        output.write_text(f"export {ref}", encoding="utf-8")

    def history_rm(self, ref: str) -> None:
        self._raise("rm")
        self.removed.append(ref)

    def _raise(self, operation: str) -> None:
        error = self.errors.get(operation)
        if error is not None:
            raise error


def make_client(tmp_path: Path, builder: FakeBuilder) -> TestClient:
    data_dir = tmp_path / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    scrubber = SecretScrubber()
    state = AppState(
        version="0.1.0.dev0",
        config=AppConfig.create(data_dir=data_dir),
        settings=SettingsStore(data_dir / "settings.json"),
        auth=AuthService(BOOTSTRAP, scrubber=scrubber),
        scrubber=scrubber,
        policy=SecurityPolicy(port=PORT),
        port=PORT,
        started_at=utcnow(),
        webui_dir=data_dir / "webui",
    )
    service = BuildHistoryService(cast(BuilderManager, builder), scrubber, demo=False)
    versioned = APIRouter()
    versioned.include_router(build_builds_router(service), prefix=PREFIX)
    app = create_app(state, extra_routers=[versioned])
    http = TestClient(app, base_url=f"http://127.0.0.1:{PORT}")
    ticket = http.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()["ticket"]
    session = http.post(
        f"{PREFIX}/auth/session",
        json={"ticket": ticket},
        headers=STATE_HEADER_ONLY,
    )
    assert session.status_code == 204
    return http


def test_builds_list_and_detail_contract(tmp_path: Path) -> None:
    builder = FakeBuilder()
    http = make_client(tmp_path, builder)

    listing = http.get(f"{PREFIX}/builds")
    assert listing.status_code == 200
    body = listing.json()
    assert set(body) == {"items"}
    assert len(body["items"]) == 2
    first = body["items"][0]
    assert set(first) == {
        "ref",
        "image",
        "name",
        "status",
        "startedAt",
        "completedAt",
        "durationSec",
        "stepsCompleted",
        "stepsTotal",
        "stepsCached",
    }
    assert first["ref"] == REF
    assert first["image"] == "demo"
    assert first["status"] == "completed"
    assert first["durationSec"] == 14.7
    assert body["items"][1]["ref"] == SECOND_REF

    limited = http.get(f"{PREFIX}/builds", params={"limit": 1})
    assert limited.status_code == 200
    assert [item["ref"] for item in limited.json()["items"]] == [REF]
    for bad_limit in (0, 51):
        invalid = http.get(f"{PREFIX}/builds", params={"limit": bad_limit})
        assert invalid.status_code == 400
        assert invalid.json()["error"]["code"] == "request.invalid"

    detail = http.get(f"{PREFIX}/builds/{REF}")
    assert detail.status_code == 200
    data = detail.json()
    assert set(data) == set(first) | {"platform", "materials", "attachments", "context"}
    assert data["platform"] == ["linux/amd64"]
    assert data["context"].startswith("%USERPROFILE%")
    assert str(HOME) not in data["context"]

    for bad_ref in ("bad-ref", OTHER_REF):
        missing = http.get(f"{PREFIX}/builds/{bad_ref}")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "build.not_found"


def test_build_log_trace_export_and_delete_contract(tmp_path: Path) -> None:
    builder = FakeBuilder()
    http = make_client(tmp_path, builder)

    log = http.get(f"{PREFIX}/builds/{REF}/log")
    assert log.status_code == 200
    assert log.headers["content-type"] == "text/plain; charset=utf-8"
    assert "%USERPROFILE%" in log.text and str(HOME) not in log.text

    trace = http.get(f"{PREFIX}/builds/{REF}/trace")
    assert trace.status_code == 200
    assert trace.headers["content-type"] == "application/json"
    parsed = json.loads(trace.text)
    assert parsed["record"] == REF
    assert parsed["path"].startswith("%USERPROFILE%")

    exported = http.post(
        f"{PREFIX}/builds/{REF}/export",
        json={"destination": str(tmp_path)},
        headers=STATE_HEADER_ONLY,
    )
    assert exported.status_code == 200
    assert exported.json() == {"path": str(tmp_path / f"{REF}.ddbuild")}
    assert (tmp_path / f"{REF}.ddbuild").read_text(encoding="utf-8") == f"export {REF}"

    bad_destination = http.post(
        f"{PREFIX}/builds/{REF}/export",
        json={"destination": str(tmp_path / "missing")},
        headers=STATE_HEADER_ONLY,
    )
    assert bad_destination.status_code == 409
    assert bad_destination.json()["error"]["code"] == "build.destination_invalid"

    invalid_body = http.post(
        f"{PREFIX}/builds/{REF}/export",
        json={},
        headers=STATE_HEADER_ONLY,
    )
    assert invalid_body.status_code == 400
    assert invalid_body.json()["error"]["code"] == "request.invalid"

    deleted = http.delete(f"{PREFIX}/builds/{REF}", headers=STATE_HEADER_ONLY)
    assert deleted.status_code == 204
    assert builder.removed == [REF]

    bad_delete = http.delete(f"{PREFIX}/builds/bad-ref", headers=STATE_HEADER_ONLY)
    assert bad_delete.status_code == 404
    assert bad_delete.json()["error"]["code"] == "build.not_found"


def test_builds_errors_builder_and_history_failure(tmp_path: Path) -> None:
    builder = FakeBuilder()
    builder.errors["ls"] = CodeError(
        ErrorBody(code="builder.docker_missing", params={"reason": "FileNotFoundError"})
    )
    http = make_client(tmp_path / "a", builder)
    response = http.get(f"{PREFIX}/builds")
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "builder.docker_missing"

    failing = FakeBuilder()
    failing.errors["ls"] = ValueError("boom")
    http2 = make_client(tmp_path / "b", failing)
    response2 = http2.get(f"{PREFIX}/builds")
    assert response2.status_code == 409
    assert response2.json()["error"]["code"] == "build.history_failed"
