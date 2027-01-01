"""Ресурсы машины и занятость песочниц: служба `GET /system/resources` (T-3.14.13)."""

from __future__ import annotations

from typing import Any, cast

import pytest

from sbx_studio.sandboxes.resources import (
    MIB_BYTES,
    MachineResources,
    ResourcesService,
    SystemResources,
    UsedResources,
    parse_memory_bytes,
)
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxSummary
from sbx_studio.sbx.parsers import SbxError


class StubClient:
    """Клиент sbx: список песочниц в памяти или заданная ошибка."""

    def __init__(
        self, sandboxes: list[SandboxSummary] | None = None, error: Exception | None = None
    ) -> None:
        self.sandboxes = sandboxes or []
        self.error = error
        self.list_calls = 0

    def list_sandboxes(self, *, on_output: Any = None) -> list[SandboxSummary]:
        del on_output
        self.list_calls += 1
        if self.error is not None:
            raise self.error
        return list(self.sandboxes)

    def as_api(self) -> SbxApi:
        return cast(SbxApi, self)


def summary(
    name: str,
    *,
    status: str = "running",
    cpus: int | None = None,
    memory: str | None = None,
    memory_mib: int | None = None,
) -> SandboxSummary:
    return SandboxSummary(
        name=name,
        id=f"id-{name}",
        agent="shell",
        status=status,
        cpus=cpus,
        memory=memory,
        memory_mib=memory_mib,
    )


def service(
    client: StubClient | None,
    *,
    cpus: int = 8,
    memory: int | None = 17_179_869_184,
) -> ResourcesService:
    return ResourcesService(
        client=client.as_api() if client is not None else None,
        machine_cpus=lambda: cpus,
        machine_memory=lambda: memory,
    )


def test_machine_and_sum_of_running_sandboxes() -> None:
    client = StubClient(
        [
            summary("one", cpus=2, memory="2048m", memory_mib=2048),
            summary("two", cpus=2, memory_mib=2048),
            summary("stopped", status="stopped", cpus=8, memory_mib=8192),
        ]
    )

    result = service(client).resources()

    assert result == SystemResources(
        machine=MachineResources(cpus=8, memory_bytes=17_179_869_184),
        used=UsedResources(
            cpus=4,
            memory_bytes=4 * 1024 * MIB_BYTES,
            sandboxes=2,
        ),
    )
    assert client.list_calls == 1


def test_memory_string_is_fallback_when_memory_mib_missing() -> None:
    client = StubClient([summary("one", cpus=1, memory="4g")])

    used = service(client).resources().used

    assert used is not None
    assert used.cpus == 1
    assert used.memory_bytes == 4 * 1024**3
    assert used.sandboxes == 1


def test_running_sandbox_without_fields_counts_zero_content() -> None:
    client = StubClient([summary("bare")])

    used = service(client).resources().used

    assert used == UsedResources(cpus=0, memory_bytes=0, sandboxes=1)


def test_no_client_gives_used_none() -> None:
    result = service(None).resources()

    assert result.machine == MachineResources(cpus=8, memory_bytes=17_179_869_184)
    assert result.used is None


def test_cli_error_gives_used_none_and_machine_still_readable() -> None:
    client = StubClient(error=SbxError("sbx.command_failed", {"args": []}, "ls failed"))

    result = service(client).resources()

    assert result.machine.cpus == 8
    assert result.used is None


def test_unknown_machine_memory_is_none() -> None:
    result = service(None, cpus=0, memory=None).resources()

    assert result.machine == MachineResources(cpus=0, memory_bytes=None)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("8192m", 8192 * 1024**2),
        ("4g", 4 * 1024**3),
        ("4 GB", 4 * 1024**3),
        ("512mb", 512 * 1024**2),
        ("1024MiB", 1024 * 1024**2),
        ("2t", 2 * 1024**4),
        ("1024", 1024),
        ("garbage", None),
        ("", None),
    ],
)
def test_parse_memory_bytes(text: str, expected: int | None) -> None:
    assert parse_memory_bytes(text) == expected
