"""Контрактный тест маршрута каталога `GET /api/v1/catalog` (FR-IMG-04, 5.2.8).

Ответ сверяется с загруженным каталогом: описания агентов и инструментов
совпадают, у `dotnet` есть список выпусков и имя параметра версии, у `python`
и `node` выпусков для выбора нет и параметра версии нет.
"""

from __future__ import annotations

from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.catalog import Catalog, build_catalog_router
from sbx_studio.app.catalog_part import build_catalog_part
from sbx_studio.catalogs import load_catalogs


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(build_catalog_part().router, prefix="/api/v1")
    return TestClient(app)


def _by_id(entries: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {entry["id"]: entry for entry in entries}


def test_catalog_matches_engine_catalog() -> None:
    response = _client().get("/api/v1/catalog")
    assert response.status_code == 200
    body: dict[str, Any] = response.json()
    assert set(body) == {"agents", "tools"}

    records = load_catalogs()
    agents = _by_id(body["agents"])
    tools = _by_id(body["tools"])
    assert list(agents) == list(records.agents)
    assert list(tools) == list(records.tools)

    for agent_id, agent_record in records.agents.items():
        entry = agents[agent_id]
        assert entry["title"] == agent_record.title
        assert entry["summary"] == agent_record.summary
        assert entry["titleEn"] == agent_record.title_en
        assert entry["summaryEn"] == agent_record.summary_en
        assert entry["versionKind"] == agent_record.version_kind.value
        assert entry["serverPort"] == agent_record.server_port

    for tool_id, tool_record in records.tools.items():
        entry = tools[tool_id]
        assert entry["title"] == tool_record.title
        assert entry["summary"] == tool_record.summary
        assert entry["titleEn"] == tool_record.title_en
        assert entry["summaryEn"] == tool_record.summary_en
        assert entry["versionKind"] == tool_record.version_kind.value
        assert entry["paramsSchema"] == tool_record.params_schema
        assert entry["defaultParams"] == tool_record.default_params


def test_catalog_releases_and_version_param() -> None:
    body = _client().get("/api/v1/catalog").json()

    agents = _by_id(body["agents"])
    opencode = agents["opencode"]
    assert opencode["versionKind"] == "release-table"
    assert opencode["serverPort"] == 4096
    assert opencode["releases"] == [
        {"version": "2.5.1", "releasedAt": "2026-12-09", "default": True},
        {"version": "2.5.0", "releasedAt": "2026-12-09", "default": False},
    ]
    shell = agents["shell"]
    assert shell["versionKind"] == "none"
    assert shell["serverPort"] is None
    assert shell["releases"] == []

    tools = _by_id(body["tools"])
    dotnet = tools["dotnet"]
    assert dotnet["versionKind"] == "metadata"
    assert dotnet["versionParam"] == "sdk"
    assert dotnet["defaultParams"] == {"sdk": "10.0.405"}
    assert dotnet["releases"] == [
        {"version": "10.0.405", "releasedAt": "2026-12-08", "default": True}
    ]
    assert dotnet["paramsSchema"]["properties"]["sdk"]["description"]
    assert dotnet["paramsSchema"]["properties"]["sdk"]["descriptionEn"]

    for fixed_id in ("python", "node"):
        fixed = tools[fixed_id]
        assert fixed["versionKind"] == "fixed"
        assert fixed["versionParam"] is None
        assert fixed["releases"] == []
        assert fixed["paramsSchema"]["type"] == "object"


def test_catalog_router_uses_given_source() -> None:
    """Роутер без логики: отдаёт то, что дал источник композиции."""
    app = FastAPI()
    app.include_router(
        build_catalog_router(lambda: Catalog(agents=[], tools=[])),
        prefix="/api/v1",
    )
    assert TestClient(app).get("/api/v1/catalog").json() == {"agents": [], "tools": []}
