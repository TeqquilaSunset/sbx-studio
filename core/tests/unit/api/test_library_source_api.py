"""Маршрут PUT /library/files/source: правка исходника YAML через API (T-3.9.1)."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.library import build_library_router
from sbx_studio.library.service import LibraryService
from sbx_studio.store.settings import SettingsStore


@pytest.fixture()
def env(tmp_path: Path) -> tuple[TestClient, Path]:
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    service.create_library(tmp_path / "demo")
    app = FastAPI()
    app.include_router(build_library_router(service), prefix="/api/v1")
    install_error_handlers(app)
    return TestClient(app), tmp_path / "demo"


def test_put_source_saves_text_and_returns_new_hash(env: tuple[TestClient, Path]) -> None:
    client, root = env
    original = client.get("/api/v1/library/files/source", params={"path": "images/opencode.yaml"})
    assert original.status_code == 200
    body = original.json()
    updated = body["content"].replace('version: "0.1.0"', 'version: "0.3.0"')

    saved = client.put(
        "/api/v1/library/files/source",
        json={"path": "images/opencode.yaml", "content": updated, "baseHash": body["hash"]},
    )

    assert saved.status_code == 200
    result = saved.json()
    assert result["path"] == "images/opencode.yaml"
    assert result["hash"] != body["hash"]
    assert 'version: "0.3.0"' in result["content"]
    assert "# Образ с агентом OpenCode" in result["content"]
    assert 'version: "0.3.0"' in (root / "images" / "opencode.yaml").read_text("utf-8")


def test_put_source_errors_have_codes_and_details(env: tuple[TestClient, Path]) -> None:
    client, _ = env
    body = client.get(
        "/api/v1/library/files/source", params={"path": "images/opencode.yaml"}
    ).json()

    stale = client.put(
        "/api/v1/library/files/source",
        json={"path": "images/opencode.yaml", "content": body["content"], "baseHash": "0" * 64},
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "library.file_changed"

    broken = client.put(
        "/api/v1/library/files/source",
        json={
            "path": "images/opencode.yaml",
            "content": 'schema: 1\ntitle: "x\n',
            "baseHash": body["hash"],
        },
    )
    assert broken.status_code == 400
    error = broken.json()["error"]
    assert error["code"] == "file.unreadable"
    assert error["details"][0]["code"] == "yaml.syntax"
    assert error["details"][0]["line"] is not None

    invalid = client.put(
        "/api/v1/library/files/source",
        json={
            "path": "images/opencode.yaml",
            "content": body["content"].replace('version: "0.1.0"', 'version: "x"'),
            "baseHash": body["hash"],
        },
    )
    assert invalid.status_code == 400
    error = invalid.json()["error"]
    assert error["code"] == "library.validation_failed"
    assert any(item["key"] == "version" for item in error["details"])

    non_yaml = client.put(
        "/api/v1/library/files/source",
        json={"path": ".gitignore", "content": "x\n", "baseHash": None},
    )
    assert non_yaml.status_code == 400
    assert non_yaml.json()["error"]["code"] == "file.kind_invalid"

    missing = client.put(
        "/api/v1/library/files/source",
        json={"path": "images/ghost.yaml", "content": "schema: 1\n", "baseHash": None},
    )
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "file.not_found"

    invalid_request = client.put("/api/v1/library/files/source", json={"path": ""})
    assert invalid_request.status_code == 400
    assert invalid_request.json()["error"]["code"] == "request.invalid"
