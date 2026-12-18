"""Служба томов: список, карточка, удаление с проверкой песочницы и сверкой (FR-VOL-01…03)."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any, cast

import pytest

from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.volumes import parse_volumes
from sbx_studio.sbx.models import SandboxSummary, VolumeInfo
from sbx_studio.shared.problems import CodeError
from sbx_studio.volumes.service import VolumeService, VolumeView


class StubClient:
    """Клиент-заглушка: тома и песочницы в памяти, вызовы записываются."""

    def __init__(
        self,
        volumes: list[VolumeInfo] | None = None,
        sandboxes: list[str] | None = None,
        *,
        keep_on_remove: bool = False,
    ) -> None:
        self.volumes = list(volumes or [])
        self.sandboxes = list(sandboxes or [])
        self.keep_on_remove = keep_on_remove
        self.list_calls: list[str | None] = []
        self.sandbox_calls = 0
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
        self.sandbox_calls += 1
        return [SandboxSummary(name=name, status="stopped") for name in self.sandboxes]

    def remove_volumes(self, names: Sequence[str], *, on_output: Any = None) -> None:
        del on_output
        self.remove_calls.append(list(names))
        if not self.keep_on_remove:
            self.volumes = [item for item in self.volumes if item.name not in names]

    def cancel_active(self) -> int:
        return 0


def _service(client: StubClient | None) -> VolumeService:
    return VolumeService(cast(SbxApi, client) if client is not None else None)


VOLUMES = [
    VolumeInfo(
        name="v1",
        sandbox_name="dotnet10",
        path="/home/agent/.nuget/packages",
        size=512,
        mode=493,
        mounted=True,
        in_use=True,
    ),
    VolumeInfo(
        name="v2",
        sandbox_name="gone",
        path="/old/data",
        size="2g",
        mode="0755",
        mounted=False,
        in_use=False,
    ),
]


def test_list_maps_fields_and_sandbox_existence() -> None:
    client = StubClient(VOLUMES, ["dotnet10"])
    views = _service(client).list()
    assert views == [
        VolumeView(
            name="v1",
            sandbox="dotnet10",
            path="/home/agent/.nuget/packages",
            size="512",
            mode="493",
            mounted=True,
            in_use=True,
            sandbox_exists=True,
        ),
        VolumeView(
            name="v2",
            sandbox="gone",
            path="/old/data",
            size="2g",
            mode="0755",
            mounted=False,
            in_use=False,
            sandbox_exists=False,
        ),
    ]
    payload = views[0].model_dump(by_alias=True)
    assert payload["sandboxExists"] is True
    assert payload["inUse"] is True
    assert client.sandbox_calls == 1
    assert client.list_calls == [None]


def test_list_passes_sandbox_filter_and_skips_sandbox_list_when_empty() -> None:
    client = StubClient(VOLUMES, ["dotnet10"])
    views = _service(client).list("dotnet10")
    assert [view.name for view in views] == ["v1"]
    assert client.list_calls == ["dotnet10"]

    empty = StubClient([], ["dotnet10"])
    assert _service(empty).list() == []
    assert empty.sandbox_calls == 0


def test_read_returns_view_or_not_found() -> None:
    client = StubClient(VOLUMES, ["dotnet10"])
    view = _service(client).read("v2")
    assert view.name == "v2"
    assert view.sandbox_exists is False

    with pytest.raises(CodeError) as caught:
        _service(client).read("ghost")
    assert caught.value.body.code == "volume.not_found"
    assert caught.value.body.params == {"name": "ghost"}


def test_remove_refuses_volume_whose_sandbox_exists() -> None:
    client = StubClient(VOLUMES, ["dotnet10"])
    with pytest.raises(CodeError) as caught:
        _service(client).remove("v1")
    body = caught.value.body
    assert body.code == "volume.in_use"
    assert body.params == {"name": "v1", "sandbox": "dotnet10"}
    assert body.hints == ["volume.hint.remove_sandbox"]
    assert client.remove_calls == []


def test_remove_refuses_in_use_volume_without_sandbox() -> None:
    client = StubClient(
        [VolumeInfo(name="v1", sandbox_name="gone", path="/d", in_use=True)],
        [],
    )
    with pytest.raises(CodeError) as caught:
        _service(client).remove("v1")
    assert caught.value.body.code == "volume.in_use"
    assert caught.value.body.params == {"name": "v1", "sandbox": "gone"}
    assert client.remove_calls == []


def test_remove_refuses_when_sandbox_exists_even_if_in_use_false() -> None:
    client = StubClient(
        [VolumeInfo(name="v1", sandbox_name="dotnet10", path="/d", in_use=False)],
        ["dotnet10"],
    )
    with pytest.raises(CodeError) as caught:
        _service(client).remove("v1")
    body = caught.value.body
    assert body.code == "volume.in_use"
    assert body.params == {"name": "v1", "sandbox": "dotnet10"}
    assert body.hints == ["volume.hint.remove_sandbox"]
    assert client.remove_calls == []


@pytest.mark.parametrize(
    "record",
    [
        {"name": "v1", "sandbox_name": "dotnet10", "path": "/d"},
        {"name": "v1", "sandbox_name": "dotnet10", "path": "/d", "in_use": "false"},
        {"name": "v1", "sandbox_name": "dotnet10", "path": "/d", "in_use": 0},
        {"name": "v1", "path": "/d", "in_use": False},
        {"name": "v1", "sandbox_name": "", "path": "/d", "in_use": False},
    ],
)
def test_remove_refuses_when_in_use_missing_invalid_or_owner_unknown(
    record: dict[str, object],
) -> None:
    volumes = parse_volumes([record])
    client = StubClient(volumes, [])
    with pytest.raises(CodeError) as caught:
        _service(client).remove("v1")
    assert caught.value.body.code == "volume.in_use"
    assert client.remove_calls == []


def test_remove_deletes_volume_of_removed_sandbox_not_in_use() -> None:
    client = StubClient(
        [VolumeInfo(name="v1", sandbox_name="gone", path="/d", in_use=False)],
        ["dotnet10"],
    )
    _service(client).remove("v1")
    assert client.remove_calls == [["v1"]]


def test_remove_deletes_and_verifies_absence() -> None:
    client = StubClient(VOLUMES, ["dotnet10"])
    _service(client).remove("v2")
    assert client.remove_calls == [["v2"]]
    # Первое чтение до удаления, второе — сверка списка после команды.
    assert client.list_calls == [None, None]


def test_remove_reports_when_volume_remains() -> None:
    client = StubClient(VOLUMES, ["dotnet10"], keep_on_remove=True)
    with pytest.raises(CodeError) as caught:
        _service(client).remove("v2")
    assert caught.value.body.code == "volume.remove_failed"
    assert caught.value.body.params == {"name": "v2"}
    assert client.remove_calls == [["v2"]]


def test_missing_client_gives_no_sbx() -> None:
    service = _service(None)
    for action in (
        lambda: service.list(),
        lambda: service.read("v1"),
        lambda: service.remove("v1"),
    ):
        with pytest.raises(CodeError) as caught:
            action()
        assert caught.value.body.code == "system.no_sbx"
