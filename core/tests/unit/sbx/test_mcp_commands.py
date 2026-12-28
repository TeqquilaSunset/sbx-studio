"""Команды MCP-серверов: аргументы, толерантный разбор, подделка и записи (T-3.7.6)."""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest

from sbx_studio.mcp.service import McpServerBody
from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, ProcessResult
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.mcp import (
    McpCommands,
    mcp_add_args,
    mcp_auth_remove_args,
    mcp_auth_status_all_args,
    mcp_auth_status_args,
    mcp_inspect_args,
    mcp_list_args,
    mcp_load_args,
    mcp_remove_args,
    mcp_unload_args,
    parse_mcp_auth_status,
    parse_mcp_server,
    parse_mcp_servers,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def test_mcp_argument_builders() -> None:
    assert mcp_list_args() == ["mcp", "ls", "--json"]
    assert mcp_inspect_args("notion") == ["mcp", "inspect", "notion", "--json"]
    assert mcp_inspect_args("notion", "my-sbx") == [
        "mcp",
        "inspect",
        "notion",
        "--json",
        "--sandbox",
        "my-sbx",
    ]

    remote = McpServerBody(
        name="acme",
        url="https://mcp.example.test/mcp",
        args=["--one", "--two"],
        working_dir="/srv/data",
        headers=["Authorization: Bearer ${api-key}", "Accept: application/json"],
        sandbox_identity_headers=True,
        local=True,
        client_id="client-1",
        oauth_authorization_server="https://auth.example.test/metadata",
        scopes=["read", "write"],
        resource="https://api.example.test/mcp",
        skip_ssrf_check=True,
    )
    assert mcp_add_args(remote) == [
        "mcp",
        "add",
        "acme",
        "--url",
        "https://mcp.example.test/mcp",
        "--args",
        "--one",
        "--args",
        "--two",
        "--dir",
        "/srv/data",
        "--header",
        "Authorization: Bearer ${api-key}",
        "--header",
        "Accept: application/json",
        "--sandbox-identity-headers",
        "--local",
        "--client-id",
        "client-1",
        "--oauth-authorization-server",
        "https://auth.example.test/metadata",
        "--scope",
        "read",
        "--scope",
        "write",
        "--resource",
        "https://api.example.test/mcp",
        "--skip-ssrf-check",
        "--skip-auth",
    ]

    local = McpServerBody(
        name="local-fs",
        command="node",
        args=["server.js"],
        working_dir="/srv/data",
    )
    assert mcp_add_args(local) == [
        "mcp",
        "add",
        "local-fs",
        "--command",
        "node",
        "--args",
        "server.js",
        "--dir",
        "/srv/data",
        "--skip-auth",
    ]

    assert mcp_remove_args("example") == ["mcp", "rm", "example", "--force"]
    assert mcp_load_args("example", "my-sbx") == [
        "mcp",
        "load",
        "example",
        "--sandbox",
        "my-sbx",
    ]
    assert mcp_unload_args("example", "my-sbx") == [
        "mcp",
        "unload",
        "example",
        "--sandbox",
        "my-sbx",
    ]
    assert mcp_auth_status_args("example") == [
        "mcp",
        "auth",
        "status",
        "example",
        "--format",
        "json",
    ]
    assert mcp_auth_status_all_args() == [
        "mcp",
        "auth",
        "status",
        "--all",
        "--format",
        "json",
    ]
    assert mcp_auth_remove_args("example") == [
        "mcp",
        "auth",
        "rm",
        "example",
        "--force",
    ]


def test_parse_mcp_servers_empty_array() -> None:
    assert parse_mcp_servers("[]\n") == []
    assert parse_mcp_servers("") == []


def test_parse_mcp_servers_reads_snake_and_camel_fields() -> None:
    payload = [
        {
            "name": "remote",
            "transport": "http",
            "url": "https://mcp.example.test/mcp",
            "args": "--one, --two",
            "working_dir": "/srv/data",
            "requires_oauth": True,
            "auth_status": "expired",
            "usable": False,
            "next_step": "sbx mcp auth remote",
            "headers": [
                {
                    "name": "Authorization",
                    "value": "Bearer ${token}",
                    "secret_set": True,
                }
            ],
            "sandbox_identity_headers": True,
            "owner": "dotnet10",
            "gateway": {"name": "local", "type": "gateway"},
            "description": "Remote server",
            "local": True,
            "oauth_authorization_server": "https://auth.example.test/metadata",
            "client_id": "client-1",
            "scopes": ["read", "write"],
            "resource": "https://api.example.test/mcp",
            "secret": "hidden",
            "token": "hidden",
            "access_token": "hidden",
            "value": "hidden",
        },
        {
            "name": "files",
            "type": "stdio",
            "command": "npx",
            "arguments": ["@modelcontextprotocol/server-filesystem", "/data"],
            "workingDir": "/home/user",
            "requiresOauth": False,
            "authStatus": "authorized",
            "usable": True,
            "nextStep": "sbx secret set files:token",
            "headerTemplates": {"X-Test": "value-${x}"},
            "sandboxIdentityHeaders": True,
            "ownerSandbox": "other",
            "gatewayName": "cloud",
        },
    ]
    servers = parse_mcp_servers(json.dumps(payload))
    assert [item["name"] for item in servers] == ["remote", "files"]

    remote = servers[0]
    assert remote == {
        "name": "remote",
        "transport": "url",
        "url": "https://mcp.example.test/mcp",
        "command": None,
        "args": ["--one", "--two"],
        "working_dir": "/srv/data",
        "requires_oauth": True,
        "auth_status": "expired",
        "usable": False,
        "next_step": "sbx mcp auth remote",
        "headers": [{"name": "Authorization", "value": "Bearer ${token}", "secret_set": True}],
        "sandbox_identity_headers": True,
        "sandbox": "dotnet10",
        "source": "local",
        "description": "Remote server",
        "local": True,
        "oauth_authorization_server": "https://auth.example.test/metadata",
        "client_id": "client-1",
        "scopes": ["read", "write"],
        "resource": "https://api.example.test/mcp",
    }
    for forbidden in ("secret", "token", "access_token", "value"):
        assert forbidden not in remote

    files = servers[1]
    assert files["transport"] == "command"
    assert files["command"] == "npx"
    assert files["url"] is None
    assert files["args"] == ["@modelcontextprotocol/server-filesystem", "/data"]
    assert files["working_dir"] == "/home/user"
    assert files["requires_oauth"] is False
    assert files["auth_status"] == "authorized"
    assert files["usable"] is True
    assert files["next_step"] == "sbx secret set files:token"
    assert files["headers"] == [{"name": "X-Test", "value": "value-${x}"}]
    assert files["sandbox_identity_headers"] is True
    assert files["sandbox"] == "other"
    assert files["source"] == "cloud"
    assert "description" not in files


def test_parse_mcp_server_defaults_and_skips_items_without_name() -> None:
    assert parse_mcp_server("not-a-dict") is None
    assert parse_mcp_server({"url": "https://mcp.example.test/mcp"}) is None
    assert parse_mcp_server({"name": "   "}) is None

    defaulted = parse_mcp_server(
        {
            "name": "needs-auth",
            "command": "node",
            "requires_oauth": True,
        }
    )
    assert defaulted is not None
    assert defaulted["auth_status"] == "unauthorized"
    assert defaulted["transport"] == "command"

    no_oauth = parse_mcp_server({"name": "plain", "url": "https://x.example/mcp"})
    assert no_oauth is not None
    assert no_oauth["auth_status"] == "not_required"
    assert no_oauth["requires_oauth"] is False
    assert no_oauth["transport"] == "url"


def test_parse_mcp_servers_accepts_wrapper_object() -> None:
    wrapped = parse_mcp_servers(
        json.dumps({"servers": [{"name": "one", "url": "https://one.example/mcp"}]})
    )
    assert [item["name"] for item in wrapped] == ["one"]
    assert parse_mcp_servers(json.dumps({"mcp_servers": []})) == []
    assert parse_mcp_servers(json.dumps({"items": None})) == []


def test_parse_mcp_servers_reports_unparsable() -> None:
    for text in (
        "not json",
        json.dumps([{"url": "https://mcp.example.test/mcp"}]),
        json.dumps([1, 2]),
        json.dumps({"foo": []}),
        json.dumps({"servers": "nope"}),
    ):
        with pytest.raises(SbxError) as error:
            parse_mcp_servers(text)
        assert error.value.body.code == "mcp.unparsable", text

    mixed = parse_mcp_servers(
        json.dumps(
            [
                {"url": "https://no-name.example/mcp"},
                {"name": "valid", "url": "https://valid.example/mcp"},
            ]
        )
    )
    assert [item["name"] for item in mixed] == ["valid"]


def test_parse_mcp_auth_status_reads_candidate_fields() -> None:
    parsed = parse_mcp_auth_status(
        json.dumps(
            {
                "auth_status": "authorized",
                "granted_scopes": ["read"],
                "requested_scopes": "read, write",
                "scopes_supported": ["read", "write"],
                "nextStep": "sbx mcp auth demo-remote",
            }
        )
    )
    assert parsed == {
        "status": "authorized",
        "scopes_granted": ["read"],
        "scopes_requested": ["read", "write"],
        "scopes_supported": ["read", "write"],
        "next_step": "sbx mcp auth demo-remote",
    }

    assert parse_mcp_auth_status("[]") is None
    assert parse_mcp_auth_status("null") is None
    assert parse_mcp_auth_status("") is None
    authorized = parse_mcp_auth_status(json.dumps({"authorized": True}))
    assert authorized is not None and authorized["status"] == "authorized"
    needed = parse_mcp_auth_status(json.dumps({"status": "needs-auth"}))
    assert needed is not None and needed["status"] == "unauthorized"
    with pytest.raises(SbxError) as error:
        parse_mcp_auth_status("not json")
    assert error.value.body.code == "mcp.unparsable"


class _Host(McpCommands):
    """Хост-заглушка примеси: запоминает вызовы и отдаёт заданные итоги."""

    def __init__(self, results: list[ProcessResult] | None = None) -> None:
        self.results = list(results or [])
        self.calls: list[dict[str, Any]] = []

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = TIMEOUT_NORMAL_S,
        on_output: Any = None,
    ) -> ProcessResult:
        self.calls.append({"args": list(args), "stdin": stdin, "timeout": timeout})
        return self.results.pop(0)


def _ok(stdout: str = "", stderr: str = "") -> ProcessResult:
    return ProcessResult(exit_code=0, stdout=stdout, stderr=stderr, duration_ms=1)


def test_client_mixin_reads_list_and_card() -> None:
    listing = json.dumps([{"name": "demo", "url": "https://mcp.example.test/mcp"}])
    card = json.dumps({"name": "demo", "url": "https://mcp.example.test/mcp"})
    host = _Host(results=[_ok(listing), _ok(card), _ok(card)])

    assert [item["name"] for item in host.mcp_list()] == ["demo"]
    assert host.mcp_inspect("demo") == {
        "name": "demo",
        "transport": "url",
        "url": "https://mcp.example.test/mcp",
        "command": None,
        "args": [],
        "working_dir": None,
        "requires_oauth": False,
        "auth_status": "not_required",
        "usable": None,
        "next_step": None,
        "headers": [],
        "sandbox_identity_headers": False,
        "sandbox": None,
        "source": None,
    }
    host.mcp_inspect("demo", sandbox="my-sbx")

    assert host.calls[0]["args"] == mcp_list_args()
    assert host.calls[1]["args"] == mcp_inspect_args("demo")
    assert host.calls[2]["args"] == mcp_inspect_args("demo", "my-sbx")
    assert all(call["timeout"] == TIMEOUT_NORMAL_S for call in host.calls)


def test_client_inspect_exit_one_not_found_is_none() -> None:
    host = _Host(
        results=[
            ProcessResult(
                exit_code=1,
                stdout="",
                stderr="error: mcp server not found\n  try: sbx mcp ls\n",
                duration_ms=1,
            )
        ]
    )
    assert host.mcp_inspect("missing") is None
    assert host.calls[0]["args"] == mcp_inspect_args("missing")


def test_client_inspect_other_nonzero_exit_is_error() -> None:
    for result in (
        ProcessResult(exit_code=1, stdout="", stderr="error: daemon unavailable", duration_ms=1),
        ProcessResult(exit_code=2, stdout="", stderr="error: boom", duration_ms=1),
    ):
        host = _Host(results=[result])
        with pytest.raises(SbxError) as error:
            host.mcp_inspect("demo")
        assert error.value.body.code == "sbx.command_failed"
        assert error.value.exit_code == result.exit_code


def test_client_mixin_text_commands_and_auth_status() -> None:
    host = _Host(
        results=[
            _ok("Registered MCP server\n"),
            _ok("Removed MCP server\n"),
            _ok("Loaded MCP server\n"),
            _ok("Unloaded MCP server\n"),
            _ok('{"status": "unauthorized", "granted_scopes": []}'),
            _ok("Removed OAuth credentials\n"),
        ]
    )

    assert host.mcp_add(["mcp", "add", "demo", "--url", "https://x/mcp", "--skip-auth"]) == (
        "Registered MCP server\n"
    )
    assert host.mcp_remove("demo") == "Removed MCP server\n"
    assert host.mcp_load("demo", "my-sbx") == "Loaded MCP server\n"
    assert host.mcp_unload("demo", "my-sbx") == "Unloaded MCP server\n"
    status = host.mcp_auth_status("demo")
    assert status is not None and status["status"] == "unauthorized"
    assert host.mcp_auth_remove("demo") == "Removed OAuth credentials\n"

    assert [call["args"] for call in host.calls] == [
        ["mcp", "add", "demo", "--url", "https://x/mcp", "--skip-auth"],
        mcp_remove_args("demo"),
        mcp_load_args("demo", "my-sbx"),
        mcp_unload_args("demo", "my-sbx"),
        mcp_auth_status_args("demo"),
        mcp_auth_remove_args("demo"),
    ]
    assert all(call["timeout"] == TIMEOUT_NORMAL_S for call in host.calls)


def test_fake_demo_servers_card_and_auth_status() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))
    servers = fake.mcp_list()
    assert [server["name"] for server in servers] == ["demo-remote", "demo-fetch", "demo-local"]
    assert servers[0]["requires_oauth"] is True
    assert servers[0]["auth_status"] == "unauthorized"
    assert servers[0]["usable"] is False
    assert servers[0]["next_step"] == "sbx mcp auth demo-remote"
    assert servers[1]["requires_oauth"] is False
    assert servers[1]["auth_status"] == "not_required"
    assert servers[1]["usable"] is True
    assert servers[2]["transport"] == "command"
    assert servers[2]["usable"] is None
    assert servers[2]["command"] == "npx"
    assert servers[2]["args"] == ["@modelcontextprotocol/server-filesystem"]

    card = fake.mcp_inspect("demo-remote")
    assert card is not None
    assert card["name"] == "demo-remote"
    assert card["url"] == "https://mcp.example.test/mcp"
    assert card["oauth_authorization_server"] is None
    assert card["client_id"] is None
    assert card["scopes"] == []
    assert card["resource"] is None
    assert card["local"] is False
    assert card["description"]
    assert fake.mcp_inspect("unknown") is None

    remote_auth = fake.mcp_auth_status("demo-remote")
    assert remote_auth == {
        "status": "unauthorized",
        "scopes_granted": [],
        "scopes_requested": [],
        "scopes_supported": [],
        "next_step": None,
    }
    fetch_auth = fake.mcp_auth_status("demo-fetch")
    assert fetch_auth is not None and fetch_auth["status"] == "not_required"
    assert fake.mcp_auth_status("unknown") is None


def test_mcp_add_error_body_hides_header_value() -> None:
    host = _Host(
        results=[
            ProcessResult(
                exit_code=1,
                stdout="",
                stderr="error: registration failed\n",
                duration_ms=1,
            )
        ]
    )
    args = [
        "mcp",
        "add",
        "srv",
        "--url",
        "https://mcp.example.test/mcp",
        "--header",
        "Authorization: Bearer abc",
        "--skip-auth",
    ]

    with pytest.raises(SbxError) as exc:
        host.mcp_add(args)

    assert exc.value.body.code == "sbx.command_failed"
    assert exc.value.body.params["args"] == [
        "mcp",
        "add",
        "srv",
        "--url",
        "https://mcp.example.test/mcp",
        "--header",
        "Authorization: ***",
        "--skip-auth",
    ]
    assert "abc" not in json.dumps(exc.value.body.model_dump(mode="json"))
    # В процесс аргументы ушли с настоящим заголовком.
    assert host.calls[0]["args"] == args


def test_fake_mutating_commands_refuse_in_demo() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))
    body = McpServerBody(name="example", url="https://mcp.example.test/mcp")
    add_args = mcp_add_args(body)

    calls: list[tuple[Any, list[str]]] = [
        (lambda: fake.mcp_add(add_args), add_args),
        (lambda: fake.mcp_remove("example"), mcp_remove_args("example")),
        (lambda: fake.mcp_load("example", "demo-tls"), mcp_load_args("example", "demo-tls")),
        (
            lambda: fake.mcp_unload("example", "demo-tls"),
            mcp_unload_args("example", "demo-tls"),
        ),
        (
            lambda: fake.mcp_auth_remove("example"),
            mcp_auth_remove_args("example"),
        ),
    ]
    for call, expected_args in calls:
        with pytest.raises(SbxError) as error:
            call()
        assert error.value.body.code == "sbx.demo_no_record"
        assert error.value.body.params["args"] == expected_args


def test_client_and_fake_expose_mcp_methods() -> None:
    for name in (
        "mcp_list",
        "mcp_inspect",
        "mcp_add",
        "mcp_remove",
        "mcp_load",
        "mcp_unload",
        "mcp_auth_status",
        "mcp_auth_remove",
    ):
        assert callable(getattr(SbxClient, name))
        assert callable(getattr(FakeSbx, name))


@pytest.mark.parametrize(
    ("args", "variant", "exit_code"),
    [
        (mcp_list_args(), None, 0),
        (
            ["mcp", "add", "example", "--url", "https://mcp.example.test/mcp", "--skip-auth"],
            "exit0",
            0,
        ),
        (
            ["mcp", "add", "example", "--url", "https://mcp.example.test/mcp", "--skip-auth"],
            "exit1",
            1,
        ),
        (["mcp", "rm", "example", "--force"], "exit0", 0),
        (["mcp", "rm", "example", "--force"], "exit1", 1),
        (["mcp", "load", "example", "--sandbox", "demo-tls"], "exit0", 0),
        (["mcp", "load", "example", "--sandbox", "demo-tls"], "exit1", 1),
        (["mcp", "unload", "example", "--sandbox", "demo-tls"], "exit0", 0),
        (["mcp", "unload", "example", "--sandbox", "demo-tls"], "exit1", 1),
        (["mcp", "inspect", "example", "--json"], "exit1", 1),
    ],
)
def test_mcp_fixture_records_are_loadable(
    args: list[str], variant: str | None, exit_code: int
) -> None:
    record = RecordStore(FIXTURES).find(args, variant=variant)
    assert record is not None, (args, variant)
    assert record.exit_code == exit_code
