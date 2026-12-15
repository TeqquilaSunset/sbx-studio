"""Тесты API библиотеки: каждый маршрут на FastAPI-приложении с реальной службой."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.images import build_images_router
from sbx_studio.api.library import build_library_router
from sbx_studio.api.network import build_network_router
from sbx_studio.store.settings import SettingsStore

COUNTERS = {"manifest": 1, "group": 1, "provider": 0, "image": 1, "store": 0, "certificate": 0}


@pytest.fixture()
def workspace(tmp_path: Path) -> Path:
    root = tmp_path / "workspaces"
    root.mkdir()
    return root


@pytest.fixture()
def client(tmp_path: Path, workspace: Path) -> TestClient:
    settings = SettingsStore(tmp_path / "settings.json")
    service = make_service(settings)
    app = FastAPI()
    # Как у интегратора: три роутера пакета под общим префиксом /api/v1.
    app.include_router(build_library_router(service), prefix="/api/v1")
    app.include_router(build_network_router(service), prefix="/api/v1")
    app.include_router(build_images_router(service), prefix="/api/v1")
    install_error_handlers(app)
    return TestClient(app)


def make_service(settings: SettingsStore) -> Any:
    from sbx_studio.library.service import LibraryService

    return LibraryService(settings)


def test_get_libraries_empty(client: TestClient) -> None:
    response = client.get("/api/v1/libraries")
    assert response.status_code == 200
    assert response.json() == []


def test_create_library_and_get_current(client: TestClient, workspace: Path) -> None:
    response = client.post(
        "/api/v1/libraries",
        json={"path": str(workspace / "demo"), "name": "Демо", "create": True},
    )
    assert response.status_code == 201
    info = response.json()
    assert info["name"] == "Демо" and info["isCurrent"] is True

    listing = client.get("/api/v1/libraries")
    assert [item["id"] for item in listing.json()] == [info["id"]]

    current = client.get("/api/v1/library")
    assert current.status_code == 200
    detail = current.json()
    assert detail["id"] == info["id"]
    assert detail["manifest"] == {"schema": 1, "title": "Демо"}
    counters = detail["counters"]
    assert counters["image"] == 1 and counters["group"] == 1


def test_post_libraries_attach_without_manifest(client: TestClient, workspace: Path) -> None:
    empty = workspace / "empty"
    empty.mkdir()
    response = client.post("/api/v1/libraries", json={"path": str(empty), "create": False})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "library.manifest_missing"


def test_patch_and_delete_library(client: TestClient, workspace: Path) -> None:
    created = client.post(
        "/api/v1/libraries", json={"path": str(workspace / "a"), "create": True}
    ).json()
    second = client.post(
        "/api/v1/libraries", json={"path": str(workspace / "b"), "create": True}
    ).json()
    renamed = client.patch(f"/api/v1/libraries/{created['id']}", json={"name": "Новое"})
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Новое"

    removed = client.delete(f"/api/v1/libraries/{second['id']}")
    assert removed.status_code == 204
    assert [item["id"] for item in client.get("/api/v1/libraries").json()] == [created["id"]]

    # единственную библиотеку удалить нельзя
    last = client.delete(f"/api/v1/libraries/{created['id']}")
    assert last.status_code == 409
    assert last.json()["error"]["code"] == "library.last_one"

    # несуществующая — 404
    missing = client.patch("/api/v1/libraries/lib-00000000", json={"name": "Х"})
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "library.not_found"


def test_library_files_and_source(client: TestClient, workspace: Path) -> None:
    client.post("/api/v1/libraries", json={"path": str(workspace / "demo"), "create": True})
    tree = client.get("/api/v1/library/files")
    assert tree.status_code == 200
    names = [child["name"] for child in tree.json()["children"]]
    assert "groups" in names and "images" in names and ".studio" not in names

    source = client.get("/api/v1/library/files/source", params={"path": "library.yaml"})
    assert source.status_code == 200
    body = source.json()
    assert body["path"] == "library.yaml"
    assert "schema: 1" in body["content"]
    assert len(body["hash"]) == 64

    escape = client.get("/api/v1/library/files/source", params={"path": "../settings.json"})
    assert escape.status_code == 400
    assert escape.json()["error"]["code"] == "library.path_escape"

    missing = client.get("/api/v1/library/files/source", params={"path": "groups/nope.yaml"})
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "file.not_found"


def test_library_validate_reports_issues(client: TestClient, workspace: Path) -> None:
    client.post("/api/v1/libraries", json={"path": str(workspace / "demo"), "create": True})
    ok = client.post("/api/v1/library/validate")
    assert ok.status_code == 200
    assert ok.json()["ok"] is True

    # Сохранение образа с ошибкой в имени хоста отвергается (400), файл не меняется.
    image = client.get("/api/v1/images").json()[0]
    detail = client.get(f"/api/v1/images/{image['id']}")
    document = detail.json()["document"]
    document["network"]["allow"] = ["https://bad.example.com"]
    saved = client.put(
        f"/api/v1/images/{image['id']}",
        json={"document": document, "baseHash": detail.json()["hash"]},
    )
    assert saved.status_code == 400
    assert saved.json()["error"]["code"] == "library.validation_failed"
    assert any(issue["code"] == "host.scheme" for issue in saved.json()["error"]["details"])

    # Файл, испорченный вне приложения, виден в проверке библиотеки.
    root = workspace / "demo"
    (root / "images" / "broken.yaml").write_bytes(
        b'schema: 1\ntitle: Broken\nversion: "1.0.0"\n'
        b"agent:\n  kind: opencode\nnetwork:\n  allow:\n    - https://bad.example.com\n"
    )
    broken = client.post("/api/v1/library/validate")
    codes = [issue["code"] for issue in broken.json()["issues"]]
    assert "host.scheme" in codes


def test_browse_endpoint(client: TestClient, workspace: Path) -> None:
    root = client.get("/api/v1/browse")
    assert root.status_code == 200
    entries = root.json()["entries"]
    assert entries and all(entry["kind"] == "drive" for entry in entries)

    nested = workspace / "папка с правами"
    nested.mkdir()
    listing = client.get("/api/v1/browse", params={"path": str(workspace)})
    assert listing.status_code == 200
    assert listing.json()["parent"] == str(workspace.parent)
    assert [entry["name"] for entry in listing.json()["entries"]] == ["папка с правами"]

    missing = client.get("/api/v1/browse", params={"path": str(workspace / "нет")})
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "browse.not_found"
