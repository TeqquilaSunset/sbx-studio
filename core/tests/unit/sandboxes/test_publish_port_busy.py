"""Публикация порта песочницы: занятый порт хоста — кодированная ошибка (T-3.13.42)."""

from __future__ import annotations

from pathlib import Path
from typing import cast

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sandboxes.ports import is_port_busy_error
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import PortMapping, SandboxSummary
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore


def busy_error(
    text: str = "Bind for 127.0.0.1:14096 failed: port is already allocated",
) -> SbxError:
    return SbxError(
        "sbx.command_failed",
        {"args": ["port", "publish", "demo", "127.0.0.1:14096:4096"], "exitCode": 1},
        "port publish failed",
        raw=f"error: {text}",
        exit_code=1,
    )


class PublishClient:
    """Клиент-заглушка: публикация падает, списки песочниц и портов в памяти."""

    def __init__(
        self,
        *,
        error: Exception | None = None,
        sandboxes: list[SandboxSummary] | None = None,
        ports: dict[str, list[PortMapping]] | None = None,
        list_error: Exception | None = None,
    ) -> None:
        self.error = error
        self.sandboxes = sandboxes or []
        self.ports = ports or {}
        self.list_error = list_error
        self.list_sandboxes_calls = 0
        self.list_ports_calls: list[str] = []
        self.publish_calls: list[tuple[str, str]] = []

    def publish_port(self, name: str, spec: str, *, on_output: object = None) -> list[PortMapping]:
        del on_output
        self.publish_calls.append((name, spec))
        if self.error is not None:
            raise self.error
        return []

    def list_sandboxes(self, *, on_output: object = None) -> list[SandboxSummary]:
        del on_output
        self.list_sandboxes_calls += 1
        if self.list_error is not None:
            raise self.list_error
        return list(self.sandboxes)

    def list_ports(self, name: str, *, on_output: object = None) -> list[PortMapping]:
        del on_output
        self.list_ports_calls.append(name)
        return list(self.ports.get(name, []))

    def cancel_active(self) -> int:
        return 0


def make_summary(name: str, *, status: str = "running") -> SandboxSummary:
    return SandboxSummary(name=name, id=f"id-{name}", agent="shell", status=status)


def make_port(host: int) -> PortMapping:
    return PortMapping(
        host_ip="127.0.0.1",
        host_port=host,
        sandbox_port=4096,
        protocol="tcp4",
        inactive=False,
    )


def make_service(tmp_path: Path, client: PublishClient) -> SandboxService:
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )
    return SandboxService(
        cast(SbxApi, client),
        engine,
        SettingsStore(tmp_path / "settings.json"),
    )


def test_publish_busy_port_names_port_and_owner(tmp_path: Path) -> None:
    client = PublishClient(
        error=busy_error(),
        sandboxes=[
            make_summary("demo"),
            make_summary("other"),
            make_summary("off", status="stopped"),
        ],
        ports={"other": [make_port(14096)]},
    )
    service = make_service(tmp_path, client)

    with pytest.raises(CodeError) as caught:
        service.publish_port("demo", sandbox_port=4096, host_port=14096)

    body = caught.value.body
    assert body.code == "sandbox.port_busy"
    assert body.params == {"port": 14096, "sandbox": "other"}
    assert body.hints == ["sandbox.hint.port_busy"]
    assert client.list_sandboxes_calls == 1
    assert client.list_ports_calls == ["other"]


def test_publish_busy_port_without_known_owner_is_unknown_code(tmp_path: Path) -> None:
    client = PublishClient(
        error=busy_error("bind: address already in use"),
        sandboxes=[make_summary("demo")],
        ports={"demo": [make_port(14096)]},
    )
    service = make_service(tmp_path, client)

    with pytest.raises(CodeError) as caught:
        service.publish_port("demo", sandbox_port=4096, host_port=14096)

    body = caught.value.body
    assert body.code == "sandbox.port_busy_unknown"
    assert body.params == {"port": 14096}
    assert body.hints == ["sandbox.hint.port_busy"]


def test_publish_busy_port_uses_sandbox_port_when_host_port_omitted(tmp_path: Path) -> None:
    client = PublishClient(error=busy_error("port is already allocated"))
    service = make_service(tmp_path, client)

    with pytest.raises(CodeError) as caught:
        service.publish_port("demo", sandbox_port=4096)

    assert caught.value.body.code == "sandbox.port_busy_unknown"
    assert caught.value.body.params == {"port": 4096}
    assert client.publish_calls == [("demo", "127.0.0.1:4096:4096")]


def test_publish_busy_port_owner_lookup_failure_still_coded(tmp_path: Path) -> None:
    client = PublishClient(
        error=busy_error(),
        list_error=SbxError("sbx.command_failed", {"args": ["ls"], "exitCode": 1}, "ls failed"),
    )
    service = make_service(tmp_path, client)

    with pytest.raises(CodeError) as caught:
        service.publish_port("demo", sandbox_port=4096, host_port=14096)

    assert caught.value.body.code == "sandbox.port_busy_unknown"
    assert caught.value.body.params == {"port": 14096}


def test_publish_other_cli_error_is_not_rewritten(tmp_path: Path) -> None:
    error = SbxError(
        "sbx.command_failed",
        {"args": ["port", "publish"], "exitCode": 1},
        "port publish failed",
        raw="error: sandbox demo is not running",
        exit_code=1,
    )
    client = PublishClient(error=error)
    service = make_service(tmp_path, client)

    with pytest.raises(SbxError) as caught:
        service.publish_port("demo", sandbox_port=4096, host_port=14096)

    assert caught.value is error
    assert client.list_sandboxes_calls == 0


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("port is already allocated", True),
        ("Bind for 127.0.0.1:4096 failed: port is already allocated", True),
        ("listen tcp4 127.0.0.1:4096: bind: address already in use", True),
        ("error: port 14096 is already in use", True),
        ("error: sandbox demo is not running", False),
        ("permission denied", False),
    ],
)
def test_port_busy_text_detection(text: str, expected: bool) -> None:
    assert is_port_busy_error(busy_error(text)) is expected
