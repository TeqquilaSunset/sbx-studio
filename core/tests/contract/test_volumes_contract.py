"""Контракт маршрутов томов: список, карточка, удаление; 404/409/503 и форма ответа."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.volumes import build_volumes_router
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import SandboxSummary, VolumeInfo
from sbx_studio.volumes.service import VolumeService

PREFIX = "/api/v1"
FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "sbx"


class StubClient:
    """Клиент-заглушка для маршрутов томов: тома, песочницы, удаление в памяти."""

    def __init__(
        self,
        volumes: list[VolumeInfo],
        sandboxes: list[str],
        *,
        keep_on_remove: bool = False,
    ) -> None:
        self.volumes = list(volumes)
        self.sandboxes = list(sandboxes)
        self.keep_on_remove = keep_on_remove
        self.list_calls: list[str | None] = []
        self.remove_calls: list[list[str]] = []

    def list_volumes(
        self, sandbox: str | None = None, *, on_output: Any = None
    ) -> list[VolumeInfo]:
        del on_output
        self.list_calls.append(sandbox)
        items = [item.model_copy(deep=True) for item in self.volumes]
        if sandbox:
            items = [item for item in items if item.sandbox_name == sandbox]
        return items

    def list_sandboxes(self, *, on_output: Any = None) -> list[SandboxSummary]:
        del on_output
        return [SandboxSummary(name=name, status="stopped") for name in self.sandboxes]

    def remove_volumes(self, names: Sequence[str], *, on_output: Any = None) -> None:
        del on_output
        self.remove_calls.append(list(names))
        if not self.keep_on_remove:
            self.volumes = [item for item in self.volumes if item.name not in names]

    def cancel_active(self) -> int:
        return 0


def _client(client: StubClient | FakeSbx | None) -> TestClient:
    app = FastAPI()
    install_error_handlers(app)
    service = VolumeService(cast(SbxApi, client) if client is not None else None)
    app.include_router(build_volumes_router(service), prefix=PREFIX)
    return TestClient(app)


VOLUMES = [
    VolumeInfo(
        name="v1",
        sandbox_name="dotnet10",
        path="/home/agent/.nuget/packages",
        size="2g",
        mode="0755",
        mounted=True,
        in_use=True,
    ),
    VolumeInfo(
        name="v2",
        sandbox_name="gone",
        path="/old/data",
        size=512,
        mode=493,
        mounted=False,
        in_use=False,
    ),
]


def test_list_and_read_volumes() -> None:
    client = StubClient(VOLUMES, ["dotnet10"])
    api = _client(client)

    response = api.get(f"{PREFIX}/volumes")
    assert response.status_code == 200
    body = response.json()
    assert [item["name"] for item in body] == ["v1", "v2"]
    assert body[0] == {
        "name": "v1",
        "sandbox": "dotnet10",
        "path": "/home/agent/.nuget/packages",
        "size": "2g",
        "mode": "0755",
        "mounted": True,
        "inUse": True,
        "sandboxExists": True,
    }
    assert body[1]["size"] == "512"
    assert body[1]["mode"] == "493"
    assert body[1]["sandboxExists"] is False

    filtered = api.get(f"{PREFIX}/volumes", params={"sandbox": "dotnet10"})
    assert filtered.status_code == 200
    assert [item["name"] for item in filtered.json()] == ["v1"]
    assert client.list_calls[-1] == "dotnet10"

    detail = api.get(f"{PREFIX}/volumes/v2")
    assert detail.status_code == 200
    assert detail.json()["name"] == "v2"


def test_missing_volume_is_not_found() -> None:
    api = _client(StubClient(VOLUMES, ["dotnet10"]))

    read = api.get(f"{PREFIX}/volumes/ghost")
    assert read.status_code == 404
    assert read.json()["error"]["code"] == "volume.not_found"
    assert read.json()["error"]["params"] == {"name": "ghost"}

    delete = api.delete(f"{PREFIX}/volumes/ghost")
    assert delete.status_code == 404
    assert delete.json()["error"]["code"] == "volume.not_found"


def test_delete_volume_success_is_204() -> None:
    client = StubClient(VOLUMES, ["dotnet10"])
    api = _client(client)

    response = api.delete(f"{PREFIX}/volumes/v2")
    assert response.status_code == 204
    assert response.content == b""
    assert client.remove_calls == [["v2"]]
    assert [item["name"] for item in api.get(f"{PREFIX}/volumes").json()] == ["v1"]


def test_delete_volume_in_use_is_conflict_with_hint() -> None:
    client = StubClient(VOLUMES, ["dotnet10"])
    api = _client(client)

    response = api.delete(f"{PREFIX}/volumes/v1")
    assert response.status_code == 409
    error = response.json()["error"]
    assert error["code"] == "volume.in_use"
    assert error["params"] == {"name": "v1", "sandbox": "dotnet10"}
    assert error["hints"] == ["volume.hint.remove_sandbox"]
    assert client.remove_calls == []


def test_delete_volume_that_remains_is_conflict() -> None:
    client = StubClient(VOLUMES, ["dotnet10"], keep_on_remove=True)
    api = _client(client)

    response = api.delete(f"{PREFIX}/volumes/v2")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "volume.remove_failed"
    assert response.json()["error"]["params"] == {"name": "v2"}


def test_without_client_all_routes_answer_503() -> None:
    api = _client(None)
    for method, path in (
        ("GET", f"{PREFIX}/volumes"),
        ("GET", f"{PREFIX}/volumes/v1"),
        ("DELETE", f"{PREFIX}/volumes/v1"),
    ):
        response = api.request(method, path)
        assert response.status_code == 503, (method, path)
        assert response.json()["error"]["code"] == "system.no_sbx"


def test_demo_fake_serves_volume_list_from_record() -> None:
    api = _client(FakeSbx(RecordStore(FIXTURES)))

    response = api.get(f"{PREFIX}/volumes")
    assert response.status_code == 200
    body = response.json()
    assert len(body) == 2
    assert all(item["sandbox"] == "dotnet10" for item in body)
    assert all(item["sandboxExists"] is True for item in body)
    assert body[0]["mounted"] is True
    assert body[1]["mounted"] is False

    filtered = api.get(f"{PREFIX}/volumes", params={"sandbox": "other"})
    assert filtered.status_code == 200
    assert filtered.json() == []
