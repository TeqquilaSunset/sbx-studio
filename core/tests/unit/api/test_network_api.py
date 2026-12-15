"""Тесты API сетевых групп: список, чтение, сохранение с комментариями, удаление."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.network import build_network_router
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
    app.include_router(build_network_router(service), prefix="/api/v1")
    install_error_handlers(app)
    return Env(client=TestClient(app), root=tmp_path / "demo")


@pytest.fixture()
def env(tmp_path: Path) -> Env:
    return make_env(tmp_path)


def group_document(client: TestClient) -> tuple[str, dict[str, Any], str]:
    listing = client.get("/api/v1/network/groups").json()
    group_id = listing[0]["id"]
    detail = client.get(f"/api/v1/network/groups/{group_id}").json()
    return group_id, detail["document"], detail["hash"]


def test_list_and_read_groups(env: Env) -> None:
    listing = env.client.get("/api/v1/network/groups")
    assert listing.status_code == 200
    groups = listing.json()
    assert [item["id"] for item in groups] == ["opencode"]
    assert groups[0]["title"] == "OpenCode"
    assert len(groups[0]["hash"]) == 64

    detail = env.client.get("/api/v1/network/groups/opencode")
    assert detail.status_code == 200
    body = detail.json()
    assert body["document"]["schema"] == 1
    assert body["document"]["hosts"][0] == "opencode.ai:443"
    assert body["modifiedAt"].endswith("Z")


def test_put_group_saves_comment_bytes(env: Env) -> None:
    group_id, document, base_hash = group_document(env.client)
    document["title"] = "OpenCode обновлённая"
    response = env.client.put(
        f"/api/v1/network/groups/{group_id}",
        json={"document": document, "baseHash": base_hash},
    )
    assert response.status_code == 200
    saved = response.json()
    assert saved["document"]["title"] == "OpenCode обновлённая"
    assert saved["hash"] != base_hash

    updated = (env.root / "groups" / "opencode.yaml").read_text("utf-8")
    assert "# Сетевая группа агента OpenCode: сайт и каталог моделей." in updated
    assert (
        "# Хосты — домены, шаблоны одним уровнем, с портом или без (модель данных, 5.2.2)."
        in updated
    )
    assert updated.count('"*.opencode.ai:443"') == 1  # кавычки на месте


def test_put_group_requires_matching_base_hash(env: Env) -> None:
    group_id, document, _ = group_document(env.client)
    stale = env.client.put(
        f"/api/v1/network/groups/{group_id}",
        json={"document": document, "baseHash": "0" * 64},
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "library.file_changed"


def test_put_group_validates_hosts(env: Env) -> None:
    group_id, document, base_hash = group_document(env.client)
    document["hosts"].append("ftp://example.com")
    response = env.client.put(
        f"/api/v1/network/groups/{group_id}",
        json={"document": document, "baseHash": base_hash},
    )
    assert response.status_code == 400
    body = response.json()["error"]
    assert body["code"] == "library.validation_failed"
    assert any(issue["code"] == "host.scheme" for issue in body["details"])


def test_put_group_unknown_fields_rejected(env: Env) -> None:
    group_id, document, base_hash = group_document(env.client)
    document["newKey"] = 1
    response = env.client.put(
        f"/api/v1/network/groups/{group_id}",
        json={"document": document, "baseHash": base_hash},
    )
    assert response.status_code == 400
    body = response.json()["error"]
    assert body["code"] == "library.validation_failed"
    assert any(issue["code"] == "schema.unknown_field" for issue in body["details"])


def test_delete_group_in_use(env: Env) -> None:
    response = env.client.delete("/api/v1/network/groups/opencode")
    assert response.status_code == 409
    body = response.json()["error"]
    assert body["code"] == "network.group_in_use"
    referencers = {issue["file"] for issue in body["details"]}
    assert referencers == {"images/opencode.yaml"}


def test_delete_unused_group(env: Env) -> None:
    created = env.client.put(
        "/api/v1/network/groups/spare",
        json={"document": {"schema": 1, "title": "Запасная", "hosts": ["spare.example.com"]}},
    )
    assert created.status_code == 200
    removed = env.client.delete("/api/v1/network/groups/spare")
    assert removed.status_code == 204
    listing = env.client.get("/api/v1/network/groups").json()
    assert [item["id"] for item in listing] == ["opencode"]


def test_read_missing_group_is_not_found(env: Env) -> None:
    response = env.client.get("/api/v1/network/groups/ghost")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "file.not_found"


# --- Пути: обратный слэш в имени не выводит файл за корень библиотеки ---


def test_put_group_with_backslash_escape_is_rejected(env: Env) -> None:
    response = env.client.put(
        "/api/v1/network/groups/..%5C..%5Cpwned",
        json={"document": {"schema": 1, "title": "Захват", "hosts": ["example.org"]}},
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "group.name_invalid"
    # Файл не появился ни в корне библиотеки, ни вне его.
    assert not (env.root.parent.parent / "pwned.yaml").exists()
    assert not (env.root / "pwned.yaml").exists()
    assert not (env.root.parent / "pwned.yaml").exists()


def test_get_and_delete_with_backslash_escape_are_rejected(env: Env) -> None:
    outside = env.root.parent.parent / "victim.yaml"
    outside.write_bytes(b"schema: 1\n")
    try:
        read = env.client.get("/api/v1/network/groups/..%5Cvictim")
        assert read.status_code == 400
        assert read.json()["error"]["code"] == "group.name_invalid"

        deleted = env.client.delete("/api/v1/network/groups/..%5Cvictim")
        assert deleted.status_code == 400
        assert deleted.json()["error"]["code"] == "group.name_invalid"
        assert outside.is_file()  # чужой файл не тронут
    finally:
        outside.unlink()


def test_group_name_with_slash_never_creates_a_file(env: Env) -> None:
    # %2F разворачивается до маршрутизации: путь с косой чертой не доходит до
    # обработчика (404), документ за корнем не появляется ни в каком виде.
    response = env.client.put(
        "/api/v1/network/groups/..%2F..%2Fpwned",
        json={"document": {"schema": 1, "title": "Захват", "hosts": ["example.org"]}},
    )
    assert response.status_code in (400, 404)
    assert not (env.root.parent.parent / "pwned.yaml").exists()
    assert not (env.root.parent / "pwned.yaml").exists()
    assert not (env.root / "pwned.yaml").exists()
