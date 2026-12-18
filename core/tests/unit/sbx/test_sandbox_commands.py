"""Команды песочниц: аргументы, проверка имени и поведение подделки (T-2.5.3/5/7)."""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.sbx.commands.sandboxes import (
    SandboxesCommands,
    create_sandbox_args,
    parse_port_mappings,
    publish_port_args,
    sandbox_name_problem,
    split_workspace_spec,
    start_sandbox_args,
    unpublish_port_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError


def _fake(tmp_path: Path) -> FakeSbx:
    return FakeSbx(RecordStore(tmp_path))


@pytest.mark.parametrize(
    ("spec", "expected"),
    [
        ("C:/work/proj", ("C:/work/proj", None, False)),
        ("C:/папка с пробелом/x", ("C:/папка с пробелом/x", None, False)),
        ("C:/work/libs:/home/agent/libs", ("C:/work/libs", "/home/agent/libs", False)),
        ("C:/work/ref:/home/agent/ref:ro", ("C:/work/ref", "/home/agent/ref", True)),
        ("C:/work/ro:ro", ("C:/work/ro", None, True)),
        ("/srv/data:/mnt/data:ro", ("/srv/data", "/mnt/data", True)),
    ],
)
def test_split_workspace_spec(spec: str, expected: tuple[str, str | None, bool]) -> None:
    assert split_workspace_spec(spec) == expected


def test_create_args_order_and_repeated_flags() -> None:
    args = create_sandbox_args(
        "demo",
        template="docker.io/library/demo:1.0.0",
        agent="shell",
        workspaces=["C:/work/one", "C:/work/two"],
        env={"B": "2", "A": "1"},
        cpus=2,
        memory="1g",
        publish=["127.0.0.1:14096:4096/tcp", "127.0.0.1:8080:80/udp"],
        skills="readwrite",
    )

    assert args == [
        "create",
        "--name",
        "demo",
        "--template",
        "docker.io/library/demo:1.0.0",
        "--pull",
        "never",
        "-e",
        "A=1",
        "-e",
        "B=2",
        "--cpus",
        "2",
        "-m",
        "1g",
        "-p",
        "127.0.0.1:14096:4096/tcp",
        "-p",
        "127.0.0.1:8080:80/udp",
        "--skills",
        "readwrite",
        "shell",
        "C:/work/one",
        "C:/work/two",
    ]


def test_create_args_pull_policy_for_registry_template() -> None:
    args = create_sandbox_args(
        "demo",
        template="nexus.corp.local:8443/sbx/demo:1.0.0",
        template_pull="always",
    )
    assert args[:8] == [
        "create",
        "--name",
        "demo",
        "--template",
        "nexus.corp.local:8443/sbx/demo:1.0.0",
        "--pull",
        "always",
        "shell",
    ]
    never = create_sandbox_args(
        "demo",
        template="nexus.corp.local:8443/sbx/demo:1.0.0",
        template_pull="never",
    )
    assert never[never.index("--pull") : never.index("--pull") + 2] == ["--pull", "never"]


def test_create_args_without_template_has_no_pull_and_default_agent() -> None:
    assert create_sandbox_args("demo") == ["create", "--name", "demo", "shell"]
    assert create_sandbox_args("demo", agent="opencode", workspaces=["C:/work"]) == [
        "create",
        "--name",
        "demo",
        "opencode",
        "C:/work",
    ]
    assert create_sandbox_args("demo", skills="off") == [
        "create",
        "--name",
        "demo",
        "--skills",
        "off",
        "shell",
    ]


def test_start_and_port_arg_builders() -> None:
    assert start_sandbox_args("demo") == ["run", "--name", "demo", "--detach"]
    assert publish_port_args("demo", "127.0.0.1:14096:4096/tcp") == [
        "port",
        "publish",
        "demo",
        "127.0.0.1:14096:4096/tcp",
        "--json",
    ]
    assert unpublish_port_args("demo", "127.0.0.1:14096:4096") == [
        "port",
        "unpublish",
        "demo",
        "127.0.0.1:14096:4096",
        "--json",
    ]


def test_parse_port_mappings_uses_tolerant_port_parser() -> None:
    ports = parse_port_mappings(
        [
            {
                "host_ip": "127.0.0.1",
                "host_port": 14096,
                "sandbox_port": 4096,
                "protocol": "tcp4",
                "inactive": False,
                "extra": "ignored",
            }
        ]
    )

    assert len(ports) == 1
    assert ports[0].host_ip == "127.0.0.1"
    assert ports[0].host_port == 14096
    assert ports[0].sandbox_port == 4096
    assert ports[0].inactive is False


@pytest.mark.parametrize(
    "name",
    [
        "ab",
        "a-b",
        "a.b",
        "web-1.local",
        "a" * 63,
        "A1-b2.c3",
    ],
)
def test_valid_sandbox_names(name: str) -> None:
    assert sandbox_name_problem(name) is None


@pytest.mark.parametrize(
    ("name", "reason"),
    [
        ("", "length"),
        ("a", "length"),
        ("a" * 64, "length"),
        ("имя", "characters"),
        ("a_b", "characters"),
        ("a b", "characters"),
        ("a/b", "characters"),
        ("a..b", "part"),
        (".ab", "part"),
        ("ab.", "part"),
        ("-ab", "part"),
        ("ab-", "part"),
        ("a.-b", "part"),
        ("default", "reserved"),
        ("Default", "reserved"),
        ("con", "reserved"),
        ("PRN", "reserved"),
        ("aux", "reserved"),
        ("nul", "reserved"),
        ("com1", "reserved"),
        ("com9", "reserved"),
        ("lpt1", "reserved"),
        ("lpt9", "reserved"),
        ("con.txt", "reserved"),
    ],
)
def test_sandbox_name_problems(name: str, reason: str) -> None:
    assert sandbox_name_problem(name) == reason


def test_fake_returns_no_record_for_changing_commands(tmp_path: Path) -> None:
    fake = _fake(tmp_path)

    with pytest.raises(SbxError) as create_error:
        fake.create_sandbox("demo", template=None)
    assert create_error.value.body.code == "sbx.demo_no_record"
    assert create_error.value.body.params["args"] == ["create", "--name", "demo", "shell"]

    with pytest.raises(SbxError) as start_error:
        fake.start_sandbox("demo")
    assert start_error.value.body.code == "sbx.demo_no_record"
    assert start_error.value.body.params["args"] == ["run", "--name", "demo", "--detach"]

    with pytest.raises(SbxError) as publish_error:
        fake.publish_port("demo", "127.0.0.1:14096:4096/tcp")
    assert publish_error.value.body.code == "sbx.demo_no_record"
    assert publish_error.value.body.params["args"] == [
        "port",
        "publish",
        "demo",
        "127.0.0.1:14096:4096/tcp",
        "--json",
    ]

    with pytest.raises(SbxError) as unpublish_error:
        fake.unpublish_port("demo", "127.0.0.1:14096:4096")
    assert unpublish_error.value.body.code == "sbx.demo_no_record"
    assert unpublish_error.value.body.params["args"] == [
        "port",
        "unpublish",
        "demo",
        "127.0.0.1:14096:4096",
        "--json",
    ]


def test_client_mixin_implements_protocol_methods() -> None:
    for method in ("create_sandbox", "start_sandbox", "publish_port", "unpublish_port"):
        assert callable(getattr(SandboxesCommands, method))
