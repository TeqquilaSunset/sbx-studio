"""Контракт маршрутов шаблонов и таров через приложение (T-2.3.6..10)."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi import APIRouter
from fastapi.testclient import TestClient
from unit.distribution.fakes import (
    StubClient,
    add_image,
    make_engine,
    make_library,
    template,
)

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
from sbx_studio.distribution import github as github_module
from sbx_studio.ops.engine import OperationContext
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized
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
        demo: bool = False,
    ) -> None:
        data_dir = tmp_path / "data"
        self.library = make_library(tmp_path)
        self.engine = make_engine(tmp_path)
        scrubber = SecretScrubber()
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=data_dir, demo=demo, port=PORT),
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


def test_import_route_creates_image_from_passport(tmp_path: Path) -> None:
    client = StubClient()
    with Harness(tmp_path, client=client.as_api()) as h:
        tar = tmp_path / "restored-2.1.0.tar"
        tar.write_bytes(b"tar-data")
        passport = {
            "schema": 1,
            "image": "restored",
            "version": "2.1.0",
            "title": "Restored",
            "agentKind": "shell",
            "agentRelease": None,
            "serverPort": 8080,
            "networkAllow": ["*.example.test:443"],
            "env": [],
            "provider": None,
            "certificates": [],
            "sbxVersion": "v0.56.0",
            "librarySchema": 1,
            "createdAt": "2026-12-16T10:00:00.000Z",
            "size": 8,
            "sha256": "0" * 64,
            "template": "docker.io/library/restored:2.1.0",
            "tar": tar.name,
        }
        (tmp_path / "restored-2.1.0.txt").write_text(json.dumps(passport), encoding="utf-8")
        client.load_adds_template = template(
            "docker.io/library/restored", "2.1.0", "sha256:restored"
        )

        imported = h.http.post(
            f"{PREFIX}/templates/import",
            json={"path": str(tar)},
            headers=STATE_HEADER_ONLY,
        )
        assert imported.status_code == 202
        done = wait_operation(h, imported.json()["id"])
        assert done.status.value == "succeeded"
        assert [step.id for step in done.steps] == ["check", "load", "verify", "image"]
        image = h.library.current().read_document("image", "restored").model
        assert image.title == "Restored"
        assert image.version == "2.1.0"
        assert image.agent.kind == "shell"
        assert image.server.port == 8080
        assert image.network.allow == ["*.example.test:443"]

        again = h.http.post(
            f"{PREFIX}/templates/import",
            json={"path": str(tar)},
            headers=STATE_HEADER_ONLY,
        )
        assert again.status_code == 202
        failed = wait_operation(h, again.json()["id"])
        assert failed.status.value == "failed"
        assert failed.error is not None
        assert failed.error.code == "image.already_exists"
        assert failed.error.params == {"name": "restored"}

        replaced = h.http.post(
            f"{PREFIX}/templates/import",
            json={"path": str(tar), "replace": True},
            headers=STATE_HEADER_ONLY,
        )
        assert replaced.status_code == 202
        assert wait_operation(h, replaced.json()["id"]).status.value == "succeeded"


def test_export_unknown_image_is_404(tmp_path: Path) -> None:
    with Harness(tmp_path, client=StubClient().as_api()) as h:
        response = h.http.post(
            f"{PREFIX}/images/ghost/export",
            headers=STATE_HEADER_ONLY,
        )
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "render.image_not_found"


def test_remove_tars_route_works_without_sbx(tmp_path: Path) -> None:
    with Harness(tmp_path, client=None) as h:
        dist = h.library.current().root / ".studio" / "dist"
        dist.mkdir(parents=True, exist_ok=True)
        first = dist / "demo-1.0.0.tar"
        second = dist / "other-2.0.0.tar"
        for tar in (first, second):
            tar.write_bytes(b"tar-data")
            (dist / f"{tar.name}.sha256").write_text("0" * 64 + f"  {tar.name}\n", encoding="utf-8")
            (dist / f"{tar.stem}.txt").write_text("{}", encoding="utf-8")

        response = h.http.post(
            f"{PREFIX}/tars/remove",
            json={"names": [first.name, second.name, "ghost.tar"]},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 200
        body = response.json()
        assert [item["name"] for item in body] == [first.name, second.name, "ghost.tar"]
        assert all(set(item) == {"name", "removed", "error"} for item in body)
        assert [item["removed"] for item in body] == [True, True, False]
        assert body[0]["error"] is None
        assert body[1]["error"] is None
        assert body[2]["error"]["code"] == "tar.not_found"
        assert body[2]["error"]["params"] == {"path": "ghost.tar"}
        assert not any(
            path.exists()
            for path in (
                first,
                second,
                dist / f"{first.name}.sha256",
                dist / f"{first.stem}.txt",
                dist / f"{second.name}.sha256",
                dist / f"{second.stem}.txt",
            )
        )


def test_remove_tars_route_rejects_empty_list(tmp_path: Path) -> None:
    with Harness(tmp_path, client=None) as h:
        empty = h.http.post(
            f"{PREFIX}/tars/remove",
            json={"names": []},
            headers=STATE_HEADER_ONLY,
        )
        assert empty.status_code == 422

        too_long = h.http.post(
            f"{PREFIX}/tars/remove",
            json={"names": ["demo-1.0.0.tar"] * 21},
            headers=STATE_HEADER_ONLY,
        )
        assert too_long.status_code == 422

        blank = h.http.post(
            f"{PREFIX}/tars/remove",
            json={"names": [""]},
            headers=STATE_HEADER_ONLY,
        )
        assert blank.status_code == 422


def test_remove_tars_route_in_demo_is_409(tmp_path: Path) -> None:
    with Harness(tmp_path, client=None, demo=True) as h:
        response = h.http.post(
            f"{PREFIX}/tars/remove",
            json={"names": ["demo-1.0.0.tar"]},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 409
        error = response.json()["error"]
        assert error["code"] == "system.demo"
        assert error["params"] == {"action": "remove_tars"}


def test_remove_tars_route_reports_tar_busy_and_unblocks_after_cancel(
    tmp_path: Path,
) -> None:
    async def pending(ctx: OperationContext) -> None:
        del ctx

    with Harness(tmp_path, client=None) as h:
        dist = h.library.current().root / ".studio" / "dist"
        dist.mkdir(parents=True, exist_ok=True)
        tar = dist / "demo-1.0.0.tar"
        tar.write_bytes(b"tar-data")
        operation = h.engine.submit(
            pending,
            type="dist.copy",
            title=Localized(code="op.dist.copy", params={"name": tar.name}),
            object=tar.name,
            params={"name": tar.name},
        )
        try:
            busy = h.http.post(
                f"{PREFIX}/tars/remove",
                json={"names": [tar.name]},
                headers=STATE_HEADER_ONLY,
            )
            assert busy.status_code == 200
            result = busy.json()[0]
            assert result["removed"] is False
            assert result["error"]["code"] == "tar.busy"
            assert result["error"]["params"] == {"name": tar.name}
            assert tar.is_file()
        finally:
            h.engine.cancel(operation.id)

        removed = h.http.post(
            f"{PREFIX}/tars/remove",
            json={"names": [tar.name]},
            headers=STATE_HEADER_ONLY,
        )
        assert removed.status_code == 200
        assert removed.json()[0]["removed"] is True
        assert not tar.exists()


def test_remove_tars_route_reports_busy_image_export(tmp_path: Path) -> None:
    async def pending(ctx: OperationContext) -> None:
        del ctx

    with Harness(tmp_path, client=None) as h:
        dist = h.library.current().root / ".studio" / "dist"
        dist.mkdir(parents=True, exist_ok=True)
        tar = dist / "demo-1.0.0.tar"
        tar.write_bytes(b"tar-data")
        operation = h.engine.submit(
            pending,
            type="image.export",
            title=Localized(code="op.image.export", params={"name": "demo"}),
            object="demo",
            params={"name": "demo"},
        )
        try:
            response = h.http.post(
                f"{PREFIX}/tars/remove",
                json={"names": [tar.name]},
                headers=STATE_HEADER_ONLY,
            )
            assert response.status_code == 200
            result = response.json()[0]
            assert result["removed"] is False
            assert result["error"]["code"] == "tar.busy"
            assert tar.is_file()
        finally:
            h.engine.cancel(operation.id)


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


def test_copy_route_works_without_sbx_and_validates_destination(tmp_path: Path) -> None:
    with Harness(tmp_path, client=None) as h:
        dist = h.library.current().root / ".studio" / "dist"
        dist.mkdir(parents=True, exist_ok=True)
        tar = dist / "demo-1.0.0.tar"
        tar.write_bytes(b"tar-data")
        out = tmp_path / "out"
        out.mkdir()

        response = h.http.post(
            f"{PREFIX}/tars/{tar.name}/copy",
            json={"destination": str(out)},
            headers=STATE_HEADER_ONLY,
        )

        assert response.status_code == 202
        body = response.json()
        assert body["type"] == "dist.copy"
        assert body["object"] == tar.name
        assert body["title"] == {"code": "op.dist.copy", "params": {"name": tar.name}}
        assert wait_operation(h, body["id"]).status.value == "succeeded"
        assert (out / tar.name).read_bytes() == b"tar-data"

        missing = h.http.post(
            f"{PREFIX}/tars/ghost.tar/copy",
            json={"destination": str(out)},
            headers=STATE_HEADER_ONLY,
        )
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "tar.not_found"

        invalid = h.http.post(
            f"{PREFIX}/tars/{tar.name}/copy",
            json={"destination": "relative"},
            headers=STATE_HEADER_ONLY,
        )
        assert invalid.status_code == 409
        error = invalid.json()["error"]
        assert error["code"] == "tar.destination_invalid"
        assert error["params"]["reason"] == "not_absolute"

        empty = h.http.post(
            f"{PREFIX}/tars/{tar.name}/copy",
            json={"destination": ""},
            headers=STATE_HEADER_ONLY,
        )
        assert empty.status_code == 400
        assert empty.json()["error"]["code"] == "request.invalid"


def test_copy_route_synced_folder_requires_confirmation(tmp_path: Path) -> None:
    with Harness(tmp_path, client=None) as h:
        dist = h.library.current().root / ".studio" / "dist"
        dist.mkdir(parents=True, exist_ok=True)
        tar = dist / "demo-1.0.0.tar"
        tar.write_bytes(b"tar-data")
        destination = tmp_path / "OneDrive" / "release"
        destination.mkdir(parents=True)

        unconfirmed = h.http.post(
            f"{PREFIX}/tars/{tar.name}/copy",
            json={"destination": str(destination)},
            headers=STATE_HEADER_ONLY,
        )
        assert unconfirmed.status_code == 409
        error = unconfirmed.json()["error"]
        assert error["code"] == "tar.destination_synced"
        assert error["params"] == {"path": str(destination), "kind": "onedrive"}
        assert error["hints"] == ["tar.hint.synced_folder"]

        confirmed = h.http.post(
            f"{PREFIX}/tars/{tar.name}/copy",
            json={"destination": str(destination), "confirmed": True},
            headers=STATE_HEADER_ONLY,
        )
        assert confirmed.status_code == 202
        assert wait_operation(h, confirmed.json()["id"]).status.value == "succeeded"
        assert (destination / tar.name).read_bytes() == b"tar-data"


def test_publish_route_validation_and_operation_without_sbx(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(github_module, "find_gh", lambda: None)
    with Harness(tmp_path, client=None) as h:
        dist = h.library.current().root / ".studio" / "dist"
        dist.mkdir(parents=True, exist_ok=True)
        tar = dist / "demo-1.0.0.tar"
        tar.write_bytes(b"tar-data")

        missing = h.http.post(
            f"{PREFIX}/tars/publish",
            json={"names": ["ghost.tar"], "repository": "owner/repo", "tag": "v1.0.0"},
            headers=STATE_HEADER_ONLY,
        )
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "tar.not_found"

        bad_repo = h.http.post(
            f"{PREFIX}/tars/publish",
            json={"names": [tar.name], "repository": "bad", "tag": "v1.0.0"},
            headers=STATE_HEADER_ONLY,
        )
        assert bad_repo.status_code == 409
        assert bad_repo.json()["error"]["code"] == "release.repository_invalid"

        unconfirmed = h.http.post(
            f"{PREFIX}/tars/publish",
            json={
                "names": [tar.name],
                "repository": "owner/repo",
                "tag": "v1.0.0",
                "replace": True,
            },
            headers=STATE_HEADER_ONLY,
        )
        assert unconfirmed.status_code == 409
        assert unconfirmed.json()["error"]["code"] == "release.replace_unconfirmed"

        invalid = h.http.post(
            f"{PREFIX}/tars/publish",
            json={},
            headers=STATE_HEADER_ONLY,
        )
        assert invalid.status_code == 400
        assert invalid.json()["error"]["code"] == "request.invalid"

        accepted = h.http.post(
            f"{PREFIX}/tars/publish",
            json={
                "names": [tar.name],
                "repository": "owner/repo",
                "tag": "v1.0.0",
                "title": "Release",
                "notes": "Notes",
            },
            headers=STATE_HEADER_ONLY,
        )
        assert accepted.status_code == 202
        body = accepted.json()
        assert body["type"] == "dist.publish"
        assert body["object"] == tar.name
        assert body["title"] == {
            "code": "op.dist.publish",
            "params": {"repository": "owner/repo", "tag": "v1.0.0"},
        }
        finished = wait_operation(h, body["id"])
        assert finished.status.value == "failed"
        assert finished.error is not None
        assert finished.error.code == "release.gh_missing"


def test_release_status_route_reports_gh(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with Harness(tmp_path, client=None) as h:
        monkeypatch.setattr(github_module, "find_gh", lambda: None)
        missing = h.http.get(f"{PREFIX}/release/status")
        assert missing.status_code == 200
        assert missing.json() == {"available": False, "loggedIn": False, "account": None}

        monkeypatch.setattr(github_module, "find_gh", lambda: "gh")
        monkeypatch.setattr(
            github_module,
            "gh_logged_in",
            lambda runner: (True, "Logged in to github.com account tester (keyring)\n"),
        )
        ready = h.http.get(f"{PREFIX}/release/status")
        assert ready.status_code == 200
        assert ready.json() == {"available": True, "loggedIn": True, "account": "tester"}


def test_kit_zip_route_packages_current_render(tmp_path: Path) -> None:
    with Harness(tmp_path, client=None) as h:
        add_image(h.library, "demo", "1.0.0")
        add_image(h.library, "empty", "1.0.0")
        kit = h.library.current().root / ".studio" / "images" / "demo" / "kit"
        (kit / "assets" / "certs").mkdir(parents=True, exist_ok=True)
        (kit / "assets" / "tools").mkdir(parents=True, exist_ok=True)
        (kit / "kit.yaml").write_bytes(b"name: demo\n")
        (kit / "assets" / "certs" / "ca.pem").write_bytes(b"cert\n")
        (kit / "assets" / "tools" / "tool.bin").write_bytes(b"tool\n")

        response = h.http.post(f"{PREFIX}/images/demo/kit/zip", headers=STATE_HEADER_ONLY)

        assert response.status_code == 200
        body = response.json()
        assert set(body) == {
            "name",
            "path",
            "size",
            "sha256",
            "createdAt",
            "image",
            "version",
            "files",
        }
        assert body["name"] == "demo-1.0.0-kit.zip"
        assert body["image"] == "demo"
        assert body["version"] == "1.0.0"
        assert body["files"] == ["assets/certs/ca.pem", "kit.yaml"]
        assert Path(body["path"]).is_file()

        not_rendered = h.http.post(f"{PREFIX}/images/empty/kit/zip", headers=STATE_HEADER_ONLY)
        assert not_rendered.status_code == 409
        error = not_rendered.json()["error"]
        assert error["code"] == "render.not_rendered"
        assert error["hints"] == ["render.hint.render_first"]

        missing = h.http.post(f"{PREFIX}/images/ghost/kit/zip", headers=STATE_HEADER_ONLY)
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "render.image_not_found"
