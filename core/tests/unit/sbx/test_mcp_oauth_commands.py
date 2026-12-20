"""Команды OAuth MCP-серверов адаптера: аргументы, разбор статуса, подделка (T-3.7.7)."""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.platform.processes import ProcessResult, ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.mcp_oauth import (
    mcp_auth_args,
    mcp_auth_remove_args,
    mcp_auth_status_args,
    parse_mcp_auth_status,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"


class _StubHandle:
    def __init__(self, result: ProcessResult) -> None:
        self._result = result

    def wait(self, timeout: float | None = None) -> ProcessResult:
        del timeout
        return self._result


class _StubRunner:
    """Бегунок-заглушка: отдаёт заданный итог и запоминает аргументы вызовов."""

    def __init__(self, *results: ProcessResult) -> None:
        self._results = list(results)
        self.started: list[list[str]] = []

    def start(self, args: Sequence[str], **_kwargs: object) -> _StubHandle:
        self.started.append(list(args))
        return _StubHandle(self._results.pop(0) if len(self._results) > 1 else self._results[0])


def _client(*results: ProcessResult) -> tuple[SbxClient, _StubRunner]:
    runner = _StubRunner(*results)
    client = SbxClient(runner=cast(ProcessRunner, runner), executable="sbx")
    return client, runner


def _result(exit_code: int, stdout: str = "", stderr: str = "") -> ProcessResult:
    return ProcessResult(exit_code=exit_code, stdout=stdout, stderr=stderr, duration_ms=2)


def test_arg_builders() -> None:
    assert mcp_auth_args("demo-remote") == ["mcp", "auth", "demo-remote"]
    assert mcp_auth_args("demo-remote", ["read", "write"]) == [
        "mcp",
        "auth",
        "demo-remote",
        "--scope",
        "read",
        "--scope",
        "write",
    ]
    assert mcp_auth_args("demo-remote", no_scope=True) == [
        "mcp",
        "auth",
        "demo-remote",
        "--no-scope",
    ]
    assert mcp_auth_args("demo-remote", ["read"], no_scope=True) == [
        "mcp",
        "auth",
        "demo-remote",
        "--scope",
        "read",
        "--no-scope",
    ]
    assert mcp_auth_status_args("demo-remote") == [
        "mcp",
        "auth",
        "status",
        "demo-remote",
        "--format",
        "json",
    ]
    assert mcp_auth_remove_args("demo-remote") == [
        "mcp",
        "auth",
        "rm",
        "demo-remote",
        "--force",
    ]


def test_parse_status_object_with_scopes_and_next_step() -> None:
    payload = {
        "status": "authorized",
        "scopes_granted": ["read", "write"],
        "scopes_requested": "read, write",
        "scopes_supported": ["read", "write", "admin"],
        "next_step": "sbx mcp auth demo-remote",
        "token": "secret-token-value",
        "access_token": "access-token-value",
        "refresh_token": "refresh-token-value",
        "secret": "secret-value",
    }
    parsed = parse_mcp_auth_status(json.dumps(payload))
    assert parsed == {
        "status": "authorized",
        "scopes_granted": ["read", "write"],
        "scopes_requested": ["read", "write"],
        "scopes_supported": ["read", "write", "admin"],
        "next_step": "sbx mcp auth demo-remote",
    }
    assert parsed is not None
    for value in (
        "secret-token-value",
        "access-token-value",
        "refresh-token-value",
        "secret-value",
    ):
        assert value not in json.dumps(parsed)


def test_parse_status_boolean_authorized_and_camel_next_step() -> None:
    parsed = parse_mcp_auth_status(
        '{"authorized": true, "granted_scopes": "read write", "nextStep": "done"}'
    )
    assert parsed is not None
    assert parsed["status"] == "authorized"
    assert parsed["scopes_granted"] == ["read", "write"]
    assert parsed["next_step"] == "done"

    denied = parse_mcp_auth_status('{"authorized": false, "hint": "sbx mcp auth demo-remote"}')
    assert denied is not None
    assert denied["status"] == "unauthorized"
    assert denied["next_step"] == "sbx mcp auth demo-remote"


def test_parse_status_string_values_map_to_known_states() -> None:
    cases = {
        "authenticated": "authorized",
        "ok": "authorized",
        "valid": "authorized",
        "not authorized": "unauthorized",
        "missing": "unauthorized",
        "none": "unauthorized",
        "required": "unauthorized",
        "expired": "expired",
        "not required": "not_required",
        "n/a": "not_required",
        "something-else": "unknown",
    }
    for raw, expected in cases.items():
        parsed = parse_mcp_auth_status(json.dumps({"state": raw}))
        assert parsed is not None, raw
        assert parsed["status"] == expected, raw


def test_parse_status_array_takes_first_element_or_none() -> None:
    parsed = parse_mcp_auth_status(
        json.dumps(
            [
                {
                    "auth_status": "expired",
                    "requested_scopes": "read",
                    "supported_scopes": ["read", "write"],
                },
                {"status": "authorized"},
            ]
        )
    )
    assert parsed is not None
    assert parsed["status"] == "expired"
    assert parsed["scopes_requested"] == ["read"]
    assert parsed["scopes_supported"] == ["read", "write"]

    assert parse_mcp_auth_status("[]") is None
    assert parse_mcp_auth_status("   \n") is None
    assert parse_mcp_auth_status("null") is None


def test_parse_status_rejects_non_object_element() -> None:
    with pytest.raises(SbxError) as caught:
        parse_mcp_auth_status('["not-an-object"]')
    assert caught.value.body.code == "sbx.parse_failed"

    with pytest.raises(SbxError) as caught_broken:
        parse_mcp_auth_status("{broken")
    assert caught_broken.value.body.code == "sbx.parse_failed"


def test_client_status_runs_json_command_and_parses() -> None:
    stdout = json.dumps({"status": "authorized", "scopes_granted": ["read"]}) + "\n"
    client, runner = _client(_result(0, stdout=stdout))

    parsed = client.mcp_auth_status("demo-remote")

    assert runner.started == [["sbx", "mcp", "auth", "status", "demo-remote", "--format", "json"]]
    assert parsed is not None
    assert parsed["status"] == "authorized"
    assert parsed["scopes_granted"] == ["read"]

    empty_client, _ = _client(_result(0, stdout=""))
    assert empty_client.mcp_auth_status("missing") is None


def test_client_status_failure_is_command_failed() -> None:
    client, _ = _client(_result(1, stderr="error: mcp server not found\ntry: sbx mcp ls\n"))
    with pytest.raises(SbxError) as caught:
        client.mcp_auth_status("missing")
    assert caught.value.exit_code == 1


def test_client_remove_returns_text_and_checks_exit_code() -> None:
    client, runner = _client(_result(0, stdout="Removed credentials for demo-remote\n"))
    output = client.mcp_auth_remove("demo-remote")
    assert runner.started == [["sbx", "mcp", "auth", "rm", "demo-remote", "--force"]]
    assert output == "Removed credentials for demo-remote\n"

    failed, _ = _client(_result(1, stderr="error: mcp server not found\n"))
    with pytest.raises(SbxError) as caught:
        failed.mcp_auth_remove("missing")
    assert caught.value.exit_code == 1


def test_fake_statuses_and_remove_refusal() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))

    # В FakeSbx статус авторизации отдаёт примесь McpFake (идёт раньше по MRO):
    # словарь полнее, чем у отдельной McpOAuthFake, — сверяем поле статуса.
    remote = fake.mcp_auth_status("demo-remote")
    fetch = fake.mcp_auth_status("demo-fetch")
    local = fake.mcp_auth_status("demo-local")
    assert remote is not None and remote["status"] == "unauthorized"
    assert fetch is not None and fetch["status"] == "not_required"
    assert local is not None and local["status"] == "not_required"
    assert fake.mcp_auth_status("unknown") is None

    with pytest.raises(SbxError) as caught:
        fake.mcp_auth_remove("demo-remote")
    assert caught.value.body.code == "sbx.demo_no_record"
    assert caught.value.body.params["args"] == [
        "mcp",
        "auth",
        "rm",
        "demo-remote",
        "--force",
    ]


def test_synthetic_auth_fixtures_are_loadable() -> None:
    store = RecordStore(FIXTURES)
    status_args = ["mcp", "auth", "status", "demo-remote", "--format", "json"]
    assert store.find(status_args, variant="exit1") is not None
    remove_args = ["mcp", "auth", "rm", "demo-remote", "--force"]
    assert store.find(remove_args, variant="exit0") is not None
    assert store.find(remove_args, variant="exit1") is not None
    # Базовых записей у синтетических вариантов нет: в демо меняющие команды
    # по-прежнему отказывают sbx.demo_no_record.
    assert store.find(remove_args) is None
