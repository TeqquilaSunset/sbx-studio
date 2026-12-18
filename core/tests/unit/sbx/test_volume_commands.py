"""Команды томов: аргументы, терпимый разбор volume ls, подделка и запись."""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest

from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, ProcessResult
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.volumes import (
    VolumesCommands,
    parse_volumes,
    volume_ls_args,
    volume_rm_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import VolumeInfo
from sbx_studio.sbx.parsers import SbxError

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"


def test_volume_args_builders() -> None:
    assert volume_ls_args() == ["volume", "ls", "--format", "json"]
    assert volume_ls_args("dotnet10") == [
        "volume",
        "ls",
        "--sandbox",
        "dotnet10",
        "--format",
        "json",
    ]
    assert volume_rm_args(["one"]) == ["volume", "rm", "one", "--force"]
    assert volume_rm_args(["one", "two"]) == ["volume", "rm", "one", "two", "--force"]


def test_parse_volumes_accepts_numbers_strings_and_bools() -> None:
    text = json.dumps(
        [
            {
                "name": "v1",
                "sandbox_name": "sbx",
                "path": "/data",
                "size": 512,
                "mode": 493,
                "mounted": True,
                "in_use": False,
                "extra": "ignored",
            },
            {
                "name": "v2",
                "sandbox_name": "sbx",
                "path": "/tmp",
                "size": "1g",
                "mode": "0755",
                "mounted": "yes",
                "in_use": 1,
            },
            {"name": "v3"},
            "not-an-object",
        ]
    )
    items = parse_volumes(text)
    assert items[0] == VolumeInfo(
        name="v1",
        sandbox_name="sbx",
        path="/data",
        size=512,
        mode=493,
        mounted=True,
        in_use=False,
    )
    assert items[1].size == "1g"
    assert items[1].mode == "0755"
    assert items[1].mounted is False
    # Не булево in_use трактуется как «используется» — защита перед удалением строгая.
    assert items[1].in_use is True
    assert items[2] == VolumeInfo(name="v3", in_use=True)
    assert items[3] == VolumeInfo()


def test_parse_volumes_safe_defaults_for_missing_owner_and_in_use() -> None:
    text = json.dumps(
        [
            {"name": "no-flag", "sandbox_name": "sbx", "path": "/a"},
            {"name": "str-flag", "sandbox_name": "sbx", "path": "/b", "in_use": "false"},
            {"name": "explicit-false", "sandbox_name": "sbx", "path": "/c", "in_use": False},
            {"name": "no-owner", "path": "/d", "in_use": False},
            {"name": "empty-owner", "sandbox_name": "", "path": "/e", "in_use": False},
        ]
    )
    items = parse_volumes(text)
    assert [item.in_use for item in items] == [True, True, False, True, True]
    assert items[3].sandbox_name == ""
    assert items[4].sandbox_name == ""


def test_parse_volumes_accepts_payload_and_empty() -> None:
    assert parse_volumes([]) == []
    assert parse_volumes(None) == []
    payload = [{"name": "v", "sandbox_name": "s", "path": "/p", "mounted": True}]
    expected = [VolumeInfo(name="v", sandbox_name="s", path="/p", mounted=True, in_use=True)]
    assert parse_volumes(payload) == expected


def test_parse_volumes_reports_parse_failed() -> None:
    with pytest.raises(SbxError) as malformed:
        parse_volumes("{")
    assert malformed.value.body.code == "sbx.parse_failed"
    with pytest.raises(SbxError) as wrong_shape:
        parse_volumes('{"volumes": []}')
    assert wrong_shape.value.body.code == "sbx.parse_failed"
    assert wrong_shape.value.body.params["expected"] == "array"


class Host(VolumesCommands):
    """Хост-заглушка примеси: записывает аргументы и отдаёт заданный ответ."""

    def __init__(self, payload: Any, *, exit_code: int = 0) -> None:
        self.payload = payload
        self.exit_code = exit_code
        self.run_calls: list[tuple[list[str], float | None]] = []
        self.json_calls: list[tuple[list[str], str]] = []

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = TIMEOUT_NORMAL_S,
        on_output: Any = None,
    ) -> ProcessResult:
        del stdin, on_output
        self.run_calls.append((list(args), timeout))
        return ProcessResult(
            exit_code=self.exit_code,
            stdout="" if self.exit_code else "removed\n",
            stderr="error: denied" if self.exit_code else "",
            duration_ms=1,
        )

    def _run_and_parse_json(
        self,
        args: Sequence[str],
        *,
        what: str,
        stdin: bytes | None = None,
        timeout: float | None = TIMEOUT_NORMAL_S,
        on_output: Any = None,
    ) -> Any:
        del stdin, timeout, on_output
        self.json_calls.append((list(args), what))
        return self.payload


def test_list_volumes_calls_cli_and_parses() -> None:
    host = Host([{"name": "v1", "sandbox_name": "sbx", "path": "/data", "mounted": True}])
    items = host.list_volumes()
    assert [item.name for item in items] == ["v1"]
    assert host.json_calls == [(["volume", "ls", "--format", "json"], "volume ls")]

    host.list_volumes("dotnet10")
    assert host.json_calls[-1] == (
        ["volume", "ls", "--sandbox", "dotnet10", "--format", "json"],
        "volume ls",
    )


def test_remove_volumes_passes_force_and_raises_on_failure() -> None:
    host = Host([])
    host.remove_volumes(["v1", "v2"])
    assert host.run_calls == [(["volume", "rm", "v1", "v2", "--force"], TIMEOUT_NORMAL_S)]

    failing = Host([], exit_code=1)
    with pytest.raises(SbxError) as caught:
        failing.remove_volumes(["v1"])
    assert caught.value.body.code == "sbx.command_failed"
    assert caught.value.exit_code == 1


def test_fake_lists_volumes_from_record_and_filters_by_sandbox() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))

    items = fake.list_volumes()
    assert [item.name for item in items] == [
        "sbx-vol-dotnet10-nuget-4f2a9c1e",
        "sbx-vol-dotnet10-tools-8b7d3e02",
    ]
    assert all(item.sandbox_name == "dotnet10" for item in items)
    assert [item.mounted for item in items] == [True, False]
    assert [item.in_use for item in items] == [True, False]
    assert items[0].path == "/home/agent/.nuget/packages"
    assert items[0].size == "2g"
    assert items[0].mode == "0755"

    assert [item.name for item in fake.list_volumes("dotnet10")] == [item.name for item in items]
    assert fake.list_volumes("other") == []


def test_fake_remove_is_unavailable_in_demo() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))

    with pytest.raises(SbxError) as caught:
        fake.remove_volumes(["v1"])
    assert caught.value.body.code == "sbx.demo_no_record"
    assert caught.value.body.params["args"] == ["volume", "rm", "v1", "--force"]


def test_client_mixin_exposes_protocol_methods() -> None:
    for name in ("list_volumes", "remove_volumes"):
        assert hasattr(VolumesCommands, name)
        assert hasattr(SbxClient, name)
        assert hasattr(FakeSbx, name)
