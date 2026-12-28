"""Контракт маршрута файла кита: GET /api/v1/images/{image_id}/render/file (T-3.13.88).

Приложение собрано настоящим корнем композиции (`compose`): библиотека,
рендер и кит — настоящие, клиент `sbx` — подделка на записях репозитория.
Маршрут отдаёт текст файла кита из `outputs` последнего рендера; без `sbx`
и в демо-режиме он работает от одной библиотеки.
"""

from __future__ import annotations

import hashlib
import json
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.composition import compose
from sbx_studio.app.config import AppConfig
from sbx_studio.app.demo import ensure_demo_library
from sbx_studio.app.state import AppState
from sbx_studio.library.service import LibraryService
from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.render.file import MAX_CONTENT_BYTES
from sbx_studio.render.writer import PREVIOUS_DIR_NAME
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import MASK, SecretScrubber
from sbx_studio.store.settings import SettingsStore

REPO_ROOT = Path(__file__).resolve().parents[3]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"
BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}

SECOND_IMAGE = """\
schema: 1
title: "Второй образ"
version: "0.1.0"
agent:
  kind: opencode
network:
  groups:
    - opencode
server:
  autostart: true
  port: 4096
"""


class Harness:
    """Приложение с корнем композиции и библиотекой со стартовым набором."""

    def __init__(self, tmp_path: Path, *, sbx: Any = "fake", demo: bool = False) -> None:
        self.data_dir = tmp_path / "data"
        scrubber = SecretScrubber()
        settings = SettingsStore(self.data_dir / "settings.json")
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=self.data_dir, demo=demo, port=PORT),
            settings=settings,
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=self.data_dir / "webui",
        )
        if demo:
            self.root = ensure_demo_library(settings, self.data_dir)
        else:
            self.library = LibraryService(settings)
            self.library.create_library(tmp_path / "lib", "Тест")
            self.root = self.library.current().root
            (self.root / "images" / "second.yaml").write_bytes(SECOND_IMAGE.encode("utf-8"))
        client = FakeSbx(RecordStore(FIXTURES)) if sbx == "fake" else sbx
        self.composition = compose(self.state, sbx_api=client, network_ports=False)
        self._client = TestClient(
            create_app(self.state, extra_routers=self.composition.routers),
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


@pytest.fixture()
def harness(tmp_path: Path) -> Iterator[Harness]:
    with Harness(tmp_path) as h:
        yield h


def kit_dir(h: Harness, image: str) -> Path:
    return h.composition.render.kit_dir(image)


def render(h: Harness, image: str, timeout: float = 15.0) -> None:
    """POST рендера и ожидание успешного завершения операции."""
    response = h.http.post(f"{PREFIX}/images/{image}/render", headers=STATE_HEADER_ONLY)
    assert response.status_code == 202, response.text
    op_id = response.json()["id"]
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        card = h.http.get(f"{PREFIX}/operations/{op_id}").json()
        if card["status"] in {"succeeded", "failed", "interrupted"}:
            assert card["status"] == "succeeded", card
            return
        time.sleep(0.02)
    raise AssertionError("render operation did not finish")


def add_output(kit: Path, relative: str, payload: bytes) -> None:
    """Дописывает файл в кит и в outputs render.json — как файл последнего рендера."""
    target = kit / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(payload)
    manifest_path = kit / "render.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["outputs"][relative] = hashlib.sha256(payload).hexdigest()
    text = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    manifest_path.write_bytes(text.encode("utf-8"))


def read_file(h: Harness, image: str, path: str, *, revision: str | None = None) -> Any:
    params: dict[str, str] = {"path": path}
    if revision is not None:
        params["revision"] = revision
    return h.http.get(f"{PREFIX}/images/{image}/render/file", params=params)


def read_manifest(h: Harness, image: str, *, revision: str | None = None) -> Any:
    params: dict[str, str] = {}
    if revision is not None:
        params["revision"] = revision
    return h.http.get(f"{PREFIX}/images/{image}/render/manifest", params=params)


def set_image_version(h: Harness, image: str, old: str, new: str) -> None:
    path = h.root / "images" / f"{image}.yaml"
    text = path.read_text(encoding="utf-8")
    assert old in text
    path.write_bytes(text.replace(old, new).encode("utf-8"))


def test_render_file_returns_text_file(harness: Harness) -> None:
    render(harness, "opencode")
    kit = kit_dir(harness, "opencode")
    add_output(kit, "agent/info.txt", b"first line\nsecond line\n")

    response = read_file(harness, "opencode", "kit.yaml")
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"path", "content", "truncated", "binary"}
    assert body["path"] == "kit.yaml"
    assert body["content"] == (kit / "kit.yaml").read_text(encoding="utf-8")
    assert body["truncated"] is False
    assert body["binary"] is False

    nested = read_file(harness, "opencode", "agent/info.txt")
    assert nested.status_code == 200
    assert nested.json() == {
        "path": "agent/info.txt",
        "content": "first line\nsecond line\n",
        "truncated": False,
        "binary": False,
    }


@pytest.mark.parametrize(
    "path",
    [
        "../render.json",
        "../../outside.txt",
        "agent/../../render.json",
        "/etc/passwd",
        "/kit.yaml",
        "C:/Windows/win.ini",
        "kit.yaml/",
        "./kit.yaml",
        "agent//info.txt",
        "..",
        "",
        "agent\\info.txt",
    ],
)
def test_render_file_rejects_paths_outside_kit(harness: Harness, path: str) -> None:
    render(harness, "opencode")
    response = read_file(harness, "opencode", path)
    assert response.status_code == 400, path
    error = response.json()["error"]
    assert error["code"] == "render.file_path_invalid"
    assert error["params"]["path"] == path


def test_render_file_missing_or_not_in_outputs_is_404(harness: Harness) -> None:
    render(harness, "opencode")
    kit = kit_dir(harness, "opencode")
    add_output(kit, "gone.txt", b"was here\n")
    (kit / "gone.txt").unlink()

    for path in ("missing.txt", "render.json", "assets/opencode.tar.gz", "gone.txt"):
        response = read_file(harness, "opencode", path)
        assert response.status_code == 404, path
        error = response.json()["error"]
        assert error["code"] == "render.file_not_found"
        assert error["params"] == {"path": path}

    not_rendered = read_file(harness, "second", "kit.yaml")
    assert not_rendered.status_code == 404
    error = not_rendered.json()["error"]
    assert error["code"] == "render.not_rendered"
    assert error["params"] == {"name": "second"}

    missing_image = read_file(harness, "ghost", "kit.yaml")
    assert missing_image.status_code == 404
    error = missing_image.json()["error"]
    assert error["code"] == "render.image_not_found"
    assert error["params"] == {"name": "ghost"}


def test_render_file_binary_content(harness: Harness) -> None:
    render(harness, "opencode")
    add_output(kit_dir(harness, "opencode"), "blob.bin", b"\x00\x01PNG\r\n\x1a\npayload")

    response = read_file(harness, "opencode", "blob.bin")
    assert response.status_code == 200
    assert response.json() == {
        "path": "blob.bin",
        "content": "",
        "truncated": False,
        "binary": True,
    }

    add_output(kit_dir(harness, "opencode"), "latin.txt", b"ok \xff\xfe text\n")
    text = read_file(harness, "opencode", "latin.txt")
    assert text.status_code == 200
    assert text.json() == {
        "path": "latin.txt",
        "content": "ok \ufffd\ufffd text\n",
        "truncated": False,
        "binary": False,
    }


def test_render_file_truncates_large_text_at_line_boundary(harness: Harness) -> None:
    render(harness, "opencode")
    kit = kit_dir(harness, "opencode")
    line = b"0123456789" * 9 + b"\n"
    full = line * 3200
    assert len(full) > MAX_CONTENT_BYTES
    add_output(kit, "notes.txt", full)

    response = read_file(harness, "opencode", "notes.txt")
    assert response.status_code == 200
    body = response.json()
    assert body["truncated"] is True
    assert body["binary"] is False
    content = body["content"]
    encoded = content.encode("utf-8")
    assert 0 < len(encoded) <= MAX_CONTENT_BYTES
    assert content.endswith("\n")
    assert len(encoded) % len(line) == 0
    assert full.startswith(encoded)
    assert len(encoded) + len(line) > MAX_CONTENT_BYTES

    exact = line * (MAX_CONTENT_BYTES // len(line))
    add_output(kit, "exact.txt", exact)
    exact_response = read_file(harness, "opencode", "exact.txt")
    assert exact_response.status_code == 200
    exact_body = exact_response.json()
    assert exact_body["truncated"] is False
    assert exact_body["content"] == exact.decode("utf-8")


def test_render_file_hides_secrets(harness: Harness) -> None:
    render(harness, "opencode")
    secret = "registered-kit-secret-1234567890"
    harness.state.scrubber.register(secret)
    content = (
        "api_key = supersecretvalue0123\n"
        "token: tokensecretvalue9999\n"
        "sk-abcdefghijklmnopqrstuv\n"
        f"custom: {secret}\n"
    ).encode()
    add_output(kit_dir(harness, "opencode"), "env.txt", content)

    response = read_file(harness, "opencode", "env.txt")
    assert response.status_code == 200
    body = response.json()
    assert body["binary"] is False
    assert MASK in body["content"]
    for value in ("supersecretvalue0123", "tokensecretvalue9999", "abcdefghijklmnopqrstuv"):
        assert value not in body["content"]
    assert secret not in body["content"]


def test_render_file_works_without_sbx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def forbidden(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("sbx must not be started for kit file preview")

    monkeypatch.setattr(ProcessRunner, "start", forbidden)
    monkeypatch.setattr(ProcessRunner, "run", forbidden)
    with Harness(tmp_path, sbx=None) as h:
        render(h, "opencode")
        response = read_file(h, "opencode", "kit.yaml")
        assert response.status_code == 200
        assert response.json()["content"].startswith("# syntax=docker/sandbox-kit:3\n")


def test_render_file_demo_mode(tmp_path: Path) -> None:
    with Harness(tmp_path, demo=True) as h:
        not_rendered = read_file(h, "demo-shell", "kit.yaml")
        assert not_rendered.status_code == 404
        assert not_rendered.json()["error"]["code"] == "render.not_rendered"

        render(h, "demo-shell")
        response = read_file(h, "demo-shell", "kit.yaml")
        assert response.status_code == 200
        body = response.json()
        assert body["path"] == "kit.yaml"
        assert body["content"].startswith("# syntax=docker/sandbox-kit:3\n")
        assert body["truncated"] is False
        assert body["binary"] is False

        missing = read_file(h, "demo-shell", "render.json")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "render.file_not_found"


def test_render_previous_missing_before_second_render(harness: Harness) -> None:
    """revision=previous без архива: 404 render.previous_missing."""
    before = read_manifest(harness, "opencode", revision="previous")
    assert before.status_code == 404
    error = before.json()["error"]
    assert error["code"] == "render.previous_missing"
    assert error["params"] == {"name": "opencode"}

    render(harness, "opencode")  # первый рендер архива не оставляет
    for response in (
        read_manifest(harness, "opencode", revision="previous"),
        read_file(harness, "opencode", "kit.yaml", revision="previous"),
    ):
        assert response.status_code == 404
        error = response.json()["error"]
        assert error["code"] == "render.previous_missing"
        assert error["params"] == {"name": "opencode"}

    current = read_manifest(harness, "opencode")
    assert current.status_code == 200
    assert current.json()["image"] == {"name": "opencode"}


def test_render_previous_revision_after_second_render(harness: Harness) -> None:
    """После второго рендера previous отдаёт манифест и файлы первого рендера."""
    render(harness, "opencode")
    kit = kit_dir(harness, "opencode")
    secret = "previous-render-secret-1234567890"
    harness.state.scrubber.register(secret)
    add_output(kit, "previous.txt", f"token: {secret}\n".encode())
    first_manifest = harness.http.get(f"{PREFIX}/images/opencode/render").json()
    first_kit = (kit / "kit.yaml").read_text(encoding="utf-8")

    set_image_version(harness, "opencode", 'version: "0.1.0"', 'version: "0.2.0"')
    render(harness, "opencode")

    current = harness.http.get(f"{PREFIX}/images/opencode/render").json()
    assert current != first_manifest
    assert "0.2.0" in (kit / "kit.yaml").read_text(encoding="utf-8")

    default_manifest = read_manifest(harness, "opencode")
    assert default_manifest.status_code == 200
    assert default_manifest.json() == current
    assert read_manifest(harness, "opencode", revision="current").json() == current
    previous_manifest = read_manifest(harness, "opencode", revision="previous")
    assert previous_manifest.status_code == 200
    assert previous_manifest.json() == first_manifest

    default_file = read_file(harness, "opencode", "kit.yaml")
    assert default_file.status_code == 200
    assert default_file.json()["content"] == (kit / "kit.yaml").read_text(encoding="utf-8")
    current_file = read_file(harness, "opencode", "kit.yaml", revision="current")
    assert current_file.status_code == 200
    assert current_file.json() == default_file.json()
    previous_file = read_file(harness, "opencode", "kit.yaml", revision="previous")
    assert previous_file.status_code == 200
    assert previous_file.json() == {
        "path": "kit.yaml",
        "content": first_kit,
        "truncated": False,
        "binary": False,
    }

    previous_extra = read_file(harness, "opencode", "previous.txt", revision="previous")
    assert previous_extra.status_code == 200
    content = previous_extra.json()["content"]
    assert MASK in content
    assert secret not in content
    missing_current = read_file(harness, "opencode", "previous.txt")
    assert missing_current.status_code == 404
    assert missing_current.json()["error"]["code"] == "render.file_not_found"


def test_render_previous_file_errors(harness: Harness) -> None:
    """previous: путь вне архива — 400, файл вне outputs — 404."""
    render(harness, "opencode")
    set_image_version(harness, "opencode", 'version: "0.1.0"', 'version: "0.2.0"')
    render(harness, "opencode")
    archive = kit_dir(harness, "opencode").parent / PREVIOUS_DIR_NAME
    (archive / "extra.txt").write_bytes(b"not in outputs\n")

    for path in ("../render.json", "/etc/passwd"):
        response = read_file(harness, "opencode", path, revision="previous")
        assert response.status_code == 400, path
        error = response.json()["error"]
        assert error["code"] == "render.file_path_invalid"
        assert error["params"] == {"path": path}
    for path in ("render.json", "missing.txt", "extra.txt"):
        response = read_file(harness, "opencode", path, revision="previous")
        assert response.status_code == 404, path
        error = response.json()["error"]
        assert error["code"] == "render.file_not_found"
        assert error["params"] == {"path": path}


def test_render_revision_unknown_is_request_invalid(harness: Harness) -> None:
    """Неизвестное значение revision: 400 request.invalid с полем query.revision."""
    render(harness, "opencode")
    for response in (
        read_manifest(harness, "opencode", revision="old"),
        read_manifest(harness, "opencode", revision=""),
        read_file(harness, "opencode", "kit.yaml", revision="old"),
    ):
        assert response.status_code == 400
        error = response.json()["error"]
        assert error["code"] == "request.invalid"
        assert error["details"][0]["key"] == "query.revision"
