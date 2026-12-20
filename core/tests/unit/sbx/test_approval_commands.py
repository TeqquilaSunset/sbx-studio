"""Команды входящих разрешений адаптера: аргументы, толерантный разбор, демо.

Форма элемента JSON живьём не записана (CH-07): разбор проверяется на двух
формах (snake_case и camelCase-альтернативы) и на синтетической записи
``policy-approval-ls-pending.json``, где имена полей перемешаны.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.platform.processes import ProcessResult, ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.approvals import (
    approval_inspect_args,
    approval_ls_args,
    approval_respond_args,
    parse_approval_detail,
    parse_approval_item,
    parse_approval_list,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore, load_record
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


def _ok(stdout: str) -> ProcessResult:
    return ProcessResult(exit_code=0, stdout=stdout, stderr="", duration_ms=2)


def test_arg_builders() -> None:
    assert approval_ls_args() == ["policy", "approval", "ls", "--json"]
    assert approval_inspect_args("network:abc") == [
        "policy",
        "approval",
        "inspect",
        "network:abc",
        "--json",
    ]
    assert approval_respond_args("network:abc", "allow") == [
        "policy",
        "approval",
        "respond",
        "network:abc",
        "--option",
        "allow",
    ]


def test_parse_item_accepts_snake_and_camel_forms() -> None:
    snake = parse_approval_item(
        {
            "id": "network:a",
            "sandbox_id": "web",
            "title": "api.example.com:443",
            "detail": "approval required",
            "options": [{"id": "allow", "label": "Allow"}],
            "resource_type": "network",
            "created_at": "2026-12-20T10:00:00Z",
        }
    )
    assert snake.id == "network:a"
    assert snake.sandbox == "web"
    assert snake.title == "api.example.com:443"
    assert snake.detail == "approval required"
    assert [(o.id, o.label) for o in snake.options] == [("allow", "Allow")]
    assert snake.resource_type == "network"
    assert snake.created_at == "2026-12-20T10:00:00Z"

    camel = parse_approval_item(
        {
            "approvalId": "network:b",
            "sandboxId": "web",
            "resource": "GET blocked.example.com:443/v1/data",
            "reason": "approval required",
            "method": "GET",
            "path": "/v1/data",
            "options": [{"option_id": "dismiss", "name": "Dismiss"}],
        }
    )
    assert camel.id == "network:b"
    assert camel.sandbox == "web"
    assert camel.title == "GET blocked.example.com:443/v1/data"
    # Без `detail` описанием служит `reason`.
    assert camel.detail == "approval required"
    assert camel.reason == "approval required"
    assert camel.method == "GET"
    assert camel.path == "/v1/data"
    assert [(o.id, o.label) for o in camel.options] == [("dismiss", "Dismiss")]


def test_parse_item_defaults_and_optionless_entries() -> None:
    item = parse_approval_item({"id": "network:c", "options": ["allow", {"label": "x"}, 7]})
    assert item.sandbox == ""
    assert item.title == ""
    assert item.detail == ""
    assert item.options == []  # строки и варианты без идентификатора пропускаются


def test_parse_item_without_id_is_unparsable() -> None:
    with pytest.raises(SbxError) as excinfo:
        parse_approval_item({"sandbox": "web"})
    assert excinfo.value.body.code == "network.approval_unparsable"
    assert excinfo.value.body.params["what"] == "approval"


def test_parse_list_requires_list_payload() -> None:
    assert parse_approval_list([]) == []
    with pytest.raises(SbxError) as excinfo:
        parse_approval_list({"unexpected": 1})
    assert excinfo.value.body.code == "network.approval_unparsable"


def test_parse_list_wrapped_payload_and_index_of_bad_item() -> None:
    wrapped = parse_approval_list({"approvals": [{"id": "network:a"}]})
    assert [item.id for item in wrapped] == ["network:a"]
    with pytest.raises(SbxError) as excinfo:
        parse_approval_list([{"id": "network:a"}, {"sandbox": "web"}, "junk"])
    assert excinfo.value.body.code == "network.approval_unparsable"
    assert excinfo.value.body.params["index"] == 1


def test_parse_detail_rejects_foreign_card() -> None:
    card = parse_approval_detail({"id": "network:a"}, approval_id="network:a")
    assert card.id == "network:a"
    with pytest.raises(SbxError) as excinfo:
        parse_approval_detail({"id": "network:b"}, approval_id="network:a")
    assert excinfo.value.body.code == "network.approval_unparsable"


def test_client_approval_list_and_detail_use_json_commands() -> None:
    payload = (
        '[{"id": "network:a", "sandbox": "web", "title": "api.example.com:443",'
        ' "detail": "approval required", "options": [{"id": "allow", "label": "Allow"}]}]'
    )
    client, runner = _client(_ok(payload), _ok('{"id": "network:a", "protocol": "tcp"}'))

    items = client.approval_list()
    assert runner.started[0] == ["sbx", "policy", "approval", "ls", "--json"]
    assert [item.id for item in items] == ["network:a"]

    card = client.approval_detail("network:a")
    assert runner.started[1] == ["sbx", "policy", "approval", "inspect", "network:a", "--json"]
    assert card.protocol == "tcp"


def test_client_approval_respond_returns_text_and_checks_exit_code() -> None:
    client, runner = _client(
        _ok("Response recorded: allow.\n"),
        ProcessResult(exit_code=1, stdout="", stderr="error: not pending\n", duration_ms=3),
    )

    output = client.approval_respond("network:a", "allow")
    assert runner.started[0] == [
        "sbx",
        "policy",
        "approval",
        "respond",
        "network:a",
        "--option",
        "allow",
    ]
    assert output == "Response recorded: allow.\n"

    with pytest.raises(SbxError) as excinfo:
        client.approval_respond("network:a", "dismiss")
    assert excinfo.value.body.code == "sbx.command_failed"
    assert excinfo.value.exit_code == 1


def test_pending_record_from_repo_parses_with_mixed_field_names() -> None:
    """Синтетическая запись со смешанными именами полей разбирается целиком."""
    record = load_record(FIXTURES / "policy-approval-ls-pending.json")
    items = parse_approval_list(json.loads(record.stdout))
    assert [item.id for item in items] == ["network:ZGVtby0x", "network:ZGVtby0y"]
    assert [item.sandbox for item in items] == ["probe-net", "probe-net"]
    assert items[1].method == "GET"
    assert items[1].path == "/v1/data"
    for item in items:
        assert [(o.id, o.label) for o in item.options] == [
            ("allow", "Allow"),
            ("dismiss", "Dismiss"),
        ]


def test_base_record_for_ls_args_is_the_real_empty_list() -> None:
    """Из двух записей с одними аргументами базой остаётся настоящая (пустой список)."""
    store = RecordStore(FIXTURES)
    record = store.find(approval_ls_args())
    assert record is not None and record.stdout.strip() == "[]"


def test_fake_demo_lists_two_requests_and_refuses_respond() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))
    items = fake.approval_list()
    assert [item.id for item in items] == ["network:demo-1", "network:demo-2"]
    assert [item.sandbox for item in items] == ["demo-tls", "demo-tls"]
    assert items[1].method == "GET"

    card = fake.approval_detail("network:demo-1")
    assert card.title == "api.example.com:443"
    assert [(o.id, o.label) for o in card.options] == [("allow", "Allow"), ("dismiss", "Dismiss")]

    with pytest.raises(SbxError) as excinfo:
        fake.approval_detail("network:ghost")
    assert excinfo.value.body.code == "sbx.command_failed"
    assert excinfo.value.exit_code == 1

    with pytest.raises(SbxError) as excinfo:
        fake.approval_respond("network:demo-1", "allow")
    assert excinfo.value.body.code == "sbx.demo_no_record"
