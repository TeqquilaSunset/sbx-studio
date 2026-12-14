"""Тесты маршрутов рендера: 202 и операция, render.json, ошибки 404 (T-1.6.5)."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.render import build_render_router
from sbx_studio.library.models import Image, NetworkGroup
from sbx_studio.render.operations import RenderService

from .fakes import (
    FakeContext,
    FakeEngine,
    FakeFetcher,
    FakeLibrary,
    mini_catalog,
)


def image() -> Image:
    return Image.model_validate(
        {
            "schema_version": 1,
            "title": "API test",
            "version": "1.0.0",
            "agent": {"kind": "opencode"},
            "tools": ["fake"],
            "network": {"groups": ["net"]},
            "server": {"port": 4096},
        }
    )


@dataclass
class ApiFixture:
    """Собранное приложение плюс подложки для ручного исполнения операций."""

    http: TestClient
    engine: FakeEngine
    service: RenderService


@pytest.fixture
def client(tmp_path: Path) -> ApiFixture:
    """Приложение с маршрутом рендера: служба на подложках, выполняемая вручную."""
    engine = FakeEngine()
    service = RenderService(
        engine=engine,
        library=FakeLibrary(
            images={"api": image()},
            groups={"net": NetworkGroup(schema_version=1, title="Net", hosts=["a.example.com"])},
        ),
        catalog=mini_catalog(),
        studio_dir=tmp_path / "studio",
        asset_fetcher=FakeFetcher(),
    )
    app = FastAPI()
    install_error_handlers(app)
    app.include_router(build_render_router(service), prefix="/api/v1")
    return ApiFixture(http=TestClient(app), engine=engine, service=service)


def test_submit_render_returns_operation(client: ApiFixture) -> None:
    """POST /images/{id}/render → 202 и объект операции image.render."""
    api = client
    response = api.http.post("/api/v1/images/api/render")
    assert response.status_code == 202
    body = response.json()
    assert body["type"] == "image.render"
    assert body["object"] == "api"
    assert body["status"] == "queued"
    assert body["title"]["code"] == "op.image.render"
    assert body["cancellable"] is True
    # Поля операции в camelCase (10.9).
    assert "queueClass" in body
    # Исполнение обработчика доводит кит до диска.
    asyncio.run(api.engine.run_last(FakeContext()))
    manifest = api.service.read_manifest("api")
    assert manifest["image"] == {"name": "api"}


def test_submit_validate_returns_operation(client: ApiFixture) -> None:
    """POST /images/{id}/validate → 202 и объект операции image.validate."""
    api = client
    response = api.http.post("/api/v1/images/api/validate")
    assert response.status_code == 202
    body = response.json()
    assert body["type"] == "image.validate"
    assert body["object"] == "api"
    asyncio.run(api.engine.run_last(FakeContext()))


def test_read_render_returns_manifest(client: ApiFixture) -> None:
    """GET /images/{id}/render → render.json последнего рендера."""
    api = client
    asyncio.run(api.service.submit_render("api"))
    asyncio.run(api.engine.run_last(FakeContext()))
    response = api.http.get("/api/v1/images/api/render")
    assert response.status_code == 200
    body = response.json()
    assert body["image"] == {"name": "api"}
    assert "outputs" in body and "inputs" in body


def test_read_render_before_rendering_is_404(client: ApiFixture) -> None:
    """GET до первого рендера → 404 render.not_rendered."""
    api = client
    response = api.http.get("/api/v1/images/api/render")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "render.not_rendered"


def test_routes_for_missing_image_are_404(client: ApiFixture) -> None:
    """Неизвестный образ: POST и GET отдают 404 render.image_not_found."""
    api = client
    for method, path in (
        ("post", "/api/v1/images/ghost/render"),
        ("post", "/api/v1/images/ghost/validate"),
        ("get", "/api/v1/images/ghost/render"),
    ):
        response = getattr(api.http, method)(path)
        assert response.status_code == 404, path
        assert response.json()["error"]["code"] == "render.image_not_found"


def test_submit_validate_missing_image_error_shape(client: ApiFixture) -> None:
    """Тело ошибки содержит код, параметры и технический текст (10.9)."""
    api = client
    response = api.http.post("/api/v1/images/ghost/validate")
    body = response.json()["error"]
    assert body["code"] == "render.image_not_found"
    assert body["params"] == {"name": "ghost"}
    assert body["technical"]
