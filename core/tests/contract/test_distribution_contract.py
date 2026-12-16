"""Контракт маршрутов шаблонов и таров через приложение (T-2.3.6..10)."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

from fastapi import APIRouter
from fastapi.testclient import TestClient
from unit.distribution.fakes import StubClient, make_engine, make_library, template

from sbx_studio.api.app import create_app
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.distribution_part import build_distribution_part
from sbx_studio.app.state import AppState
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
    """Каркас API и часть раздачи на заглушках."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        client: SbxApi | None,
    ) -> None:
        data_dir = tmp_path / "data"
        self.library = make_library(tmp_path)
        self.engine = make_engine(tmp_path)
        scrubber = SecretScrubber()
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=data_dir, port=PORT),
            settings=SettingsStore(data_dir / "settings.json"),
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=data_dir / "webui",
        )
        self.part = build_distribution_part(
            self.state,
            engine=self.engine,
            client=client,
            library=self.library,
        )
        versioned = APIRouter()
        versioned.include_router(self.part.router, prefix=PREFIX)
        self._client = TestClient(
            create_app(self.state, extra_routers=[versioned]),
            base_url=f"http://127.0.0.1:{PORT}",
        )
        self.http: TestClient = self._client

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


def wait_operation(h: Harness, operation_id: str, timeout: float = 5.0) -> Any:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        operation = h.engine.get(operation_id)
        if operation is not None and operation.status.value in {
            "succeeded",
            "failed",
            "interrupted",
        }:
            return operation
        time.sleep(0.02)
    raise AssertionError("operation never reached a terminal state")


def test_templates_list_on_fake_sbx(tmp_path: Path) -> None:
    client = FakeSbx(RecordStore(FIXTURES))
    with Harness(tmp_path, client=client) as h:
        response = h.http.get(f"{PREFIX}/templates")

        assert response.status_code == 200
        body = response.json()
        assert body
        expected_keys = {
            "reference",
            "repository",
            "tag",
            "digest",
            "size",
            "flavor",
            "createdAt",
            "images",
            "sandboxes",
        }
        assert all(set(item) == expected_keys for item in body)
        references = [item["reference"] for item in body]
        assert "docker.io/library/dotnet10:1.0.0" in references
        assert not any("sbx-kit-src" in ref for ref in references)
        assert not any("sandbox-kit-assembled" in ref for ref in references)
        dotnet = next(
            item for item in body if item["reference"] == "docker.io/library/dotnet10:1.0.0"
        )
        assert "dotnet10" in dotnet["sandboxes"]
        assert dotnet["images"] == []


def test_remove_export_import_routes_return_202(tmp_path: Path) -> None:
    client = StubClient()
    client.templates = [
        template("docker.io/library/opencode", "0.1.0", "sha256:aaa"),
        template("docker.io/library/other", "1.0.0", "sha256:bbb"),
    ]
    with Harness(tmp_path, client=client.as_api()) as h:
        remove = h.http.post(
            f"{PREFIX}/templates/remove",
            json={"reference": "docker.io/library/other:1.0.0"},
            headers=STATE_HEADER_ONLY,
        )
        assert remove.status_code == 202
        removed = remove.json()
        assert removed["type"] == "template.remove"
        assert removed["object"] == "docker.io/library/other:1.0.0"
        assert removed["title"] == {
            "code": "op.template.remove",
            "params": {"reference": "docker.io/library/other:1.0.0"},
        }
        assert removed["queueClass"] == "template"
        assert wait_operation(h, removed["id"]).status.value == "succeeded"

        export = h.http.post(
            f"{PREFIX}/images/opencode/export",
            headers=STATE_HEADER_ONLY,
        )
        assert export.status_code == 202
        exported = export.json()
        assert exported["type"] == "image.export"
        assert exported["object"] == "opencode"
        assert exported["title"] == {
            "code": "op.image.export",
            "params": {"name": "opencode"},
        }
        assert exported["queueClass"] is None
        assert wait_operation(h, exported["id"]).status.value == "succeeded"

        tar_path = tmp_path / "demo-1.0.0.tar"
        imported = h.http.post(
            f"{PREFIX}/templates/import",
            json={"path": str(tar_path)},
            headers=STATE_HEADER_ONLY,
        )
        assert imported.status_code == 202
        loaded = imported.json()
        assert loaded["type"] == "template.load"
        assert loaded["object"] == str(tar_path)
        assert loaded["title"] == {
            "code": "op.template.load",
            "params": {"name": "demo-1.0.0.tar"},
        }
        assert loaded["queueClass"] == "template"


def test_export_unknown_image_is_404(tmp_path: Path) -> None:
    with Harness(tmp_path, client=StubClient().as_api()) as h:
        response = h.http.post(
            f"{PREFIX}/images/ghost/export",
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "render.image_not_found"


def test_tars_route_lists_files_and_works_without_sbx(tmp_path: Path) -> None:
    with Harness(tmp_path, client=None) as h:
        assert h.http.get(f"{PREFIX}/templates").status_code == 503
        assert h.http.get(f"{PREFIX}/templates").json()["error"]["code"] == "system.no_sbx"
        dist = h.library.current().root / ".studio" / "dist"
        dist.mkdir(parents=True, exist_ok=True)
        (dist / "demo-1.0.0.tar").write_bytes(b"data")

        response = h.http.get(f"{PREFIX}/tars")

        assert response.status_code == 200
        body = response.json()
        assert len(body) == 1
        assert set(body[0]) == {
            "name",
            "size",
            "createdAt",
            "sha256",
            "passport",
            "template",
            "image",
        }
        assert body[0]["name"] == "demo-1.0.0.tar"
        assert body[0]["size"] == 4
        assert body[0]["template"] is None
        assert body[0]["image"] is None


def test_client_dependent_routes_are_503_without_sbx(tmp_path: Path) -> None:
    with Harness(tmp_path, client=None) as h:
        remove = h.http.post(
            f"{PREFIX}/templates/remove",
            json={"reference": "docker.io/library/opencode:0.1.0"},
            headers=STATE_HEADER_ONLY,
        )
        assert remove.status_code == 503
        assert remove.json()["error"]["code"] == "system.no_sbx"

        export = h.http.post(f"{PREFIX}/images/opencode/export", headers=STATE_HEADER_ONLY)
        assert export.status_code == 503
        assert export.json()["error"]["code"] == "system.no_sbx"

        imported = h.http.post(
            f"{PREFIX}/templates/import",
            json={"path": str(tmp_path / "demo-1.0.0.tar")},
            headers=STATE_HEADER_ONLY,
        )
        assert imported.status_code == 503
        assert imported.json()["error"]["code"] == "system.no_sbx"
