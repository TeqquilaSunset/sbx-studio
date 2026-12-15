"""Тесты API образов: список, чтение, сохранение; проверка — через библиотеку.

Синхронного `POST /images/{id}/validate` в ядре нет: проверка образа — операция
рендера (`tests/unit/render/test_render_api.py`), отчёт по файлам — `POST
/library/validate`.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.images import build_images_router
from sbx_studio.api.library import build_library_router
from sbx_studio.library.service import LibraryService
from sbx_studio.store.settings import SettingsStore


@dataclass
class Env:
    client: TestClient
    root: Path


def make_env(tmp_path: Path) -> Env:
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    service.create_library(tmp_path / "demo")
    app = FastAPI()
    app.include_router(build_images_router(service), prefix="/api/v1")
    app.include_router(build_library_router(service), prefix="/api/v1")
    install_error_handlers(app)
    return Env(client=TestClient(app), root=tmp_path / "demo")


@pytest.fixture()
def env(tmp_path: Path) -> Env:
    return make_env(tmp_path)


def library_report(client: TestClient) -> dict[str, Any]:
    response = client.post("/api/v1/library/validate")
    assert response.status_code == 200
    body: dict[str, Any] = response.json()
    return body


def image_envelope(client: TestClient) -> tuple[str, dict[str, Any], str]:
    listing = client.get("/api/v1/images").json()
    image_id = listing[0]["id"]
    detail = client.get(f"/api/v1/images/{image_id}").json()
    return image_id, detail["document"], detail["hash"]


def test_list_and_read_images(env: Env) -> None:
    listing = env.client.get("/api/v1/images")
    assert listing.status_code == 200
    images = listing.json()
    assert [item["id"] for item in images] == ["opencode"]
    assert images[0]["title"] == "OpenCode"

    detail = env.client.get("/api/v1/images/opencode")
    assert detail.status_code == 200
    body = detail.json()
    assert body["document"]["version"] == "0.1.0"
    assert body["document"]["agent"]["kind"] == "opencode"
    assert body["document"]["server"]["port"] == 4096
    assert body["modifiedAt"].endswith("Z")


def test_read_missing_image_is_not_found(env: Env) -> None:
    response = env.client.get("/api/v1/images/ghost")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "file.not_found"


def test_put_image_updates_document(env: Env) -> None:
    image_id, document, base_hash = image_envelope(env.client)
    document["version"] = "0.2.0"
    response = env.client.put(
        f"/api/v1/images/{image_id}", json={"document": document, "baseHash": base_hash}
    )
    assert response.status_code == 200
    saved = response.json()
    assert saved["document"]["version"] == "0.2.0"
    assert saved["hash"] != base_hash

    # комментарий шапки файла сохранён
    text = (env.root / "images" / "opencode.yaml").read_text("utf-8")
    assert "# Образ с агентом OpenCode — стартовый набор (модель данных, 5.2.7)." in text


def test_put_image_requires_matching_base_hash(env: Env) -> None:
    image_id, document, _ = image_envelope(env.client)
    response = env.client.put(
        f"/api/v1/images/{image_id}", json={"document": document, "baseHash": "0" * 64}
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "library.file_changed"


def test_put_image_validates(env: Env) -> None:
    image_id, document, base_hash = image_envelope(env.client)
    document["version"] = "не версия"
    response = env.client.put(
        f"/api/v1/images/{image_id}", json={"document": document, "baseHash": base_hash}
    )
    assert response.status_code == 400
    body = response.json()["error"]
    assert body["code"] == "library.validation_failed"
    assert any(issue["key"] == "version" for issue in body["details"])


def test_library_validate_reports_clean_starter_set(env: Env) -> None:
    assert library_report(env.client) == {"ok": True, "issues": []}


def test_library_validate_reports_issues_with_file(env: Env) -> None:
    # Неверное сохранение форма отвергает (400): сохранение не меняет файл.
    image_id, document, base_hash = image_envelope(env.client)
    document["agent"] = {"kind": "shell", "release": "2.5.0"}
    rejected = env.client.put(
        f"/api/v1/images/{image_id}", json={"document": document, "baseHash": base_hash}
    )
    assert rejected.status_code == 400
    assert rejected.json()["error"]["code"] == "library.validation_failed"
    (env.root / "images" / "opencode.yaml").write_bytes(
        b'schema: 1\ntitle: x\nversion: "0.1.0"\nagent:\n  kind: nope\n'
    )
    report = library_report(env.client)
    assert report["ok"] is False
    image_issues = [issue for issue in report["issues"] if issue["file"] == "images/opencode.yaml"]
    assert any(issue["code"] == "schema.field_invalid" for issue in image_issues)


def test_library_validate_reports_unknown_group_reference(env: Env) -> None:
    image_id, document, base_hash = image_envelope(env.client)
    document["network"]["groups"].append("ghost-group")
    saved = env.client.put(
        f"/api/v1/images/{image_id}", json={"document": document, "baseHash": base_hash}
    )
    assert saved.status_code == 200
    report = library_report(env.client)
    assert report["ok"] is False
    assert any(issue["code"] == "group.not_found" for issue in report["issues"])
