"""Команды сетевых правил адаптера: аргументы, подделка, демо-запрет."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path

import pytest

from sbx_studio.sbx.commands.policies import (
    policy_allow_args,
    policy_deny_args,
    policy_log_for_args,
    policy_remove_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def _fake() -> FakeSbx:
    return FakeSbx(RecordStore(FIXTURES))


def test_arg_builders() -> None:
    assert policy_allow_args(["a.example", "b.example"], sandbox="web") == [
        "policy",
        "allow",
        "network",
        "--sandbox",
        "web",
        "a.example,b.example",
    ]
    assert policy_deny_args("bad.example", sandbox="web", protocol="tcp,udp") == [
        "policy",
        "deny",
        "network",
        "--sandbox",
        "web",
        "--protocol",
        "tcp,udp",
        "bad.example",
    ]
    assert policy_remove_args(rule_id="r-1", sandbox="web") == [
        "policy",
        "rm",
        "network",
        "--sandbox",
        "web",
        "--id",
        "r-1",
        "--force",
    ]
    assert policy_log_for_args("web", 20) == [
        "policy",
        "log",
        "web",
        "--json",
        "--limit",
        "20",
    ]


def test_fake_rejects_rule_changes_in_demo() -> None:
    fake = _fake()
    calls: tuple[Callable[[], str], ...] = (
        lambda: fake.policy_allow(["example.com"], sandbox="dotnet10"),
        lambda: fake.policy_deny(["example.com"], sandbox="dotnet10"),
        lambda: fake.policy_remove(rule_id="r-1", sandbox="dotnet10"),
    )
    for call in calls:
        with pytest.raises(SbxError) as excinfo:
            call()
        assert excinfo.value.body.code == "sbx.demo_no_record"


def test_fake_policy_log_for_reads_record_for_any_limit(tmp_path: Path) -> None:
    records = tmp_path / "records"
    records.mkdir()
    payload = {
        "allowed": [],
        "blocked": [
            {
                "sandbox_id": "dotnet10",
                "host": "example.com:443",
                "proxy_type": "https",
                "rule": "",
                "reason": "default-deny",
                "count": 3,
                "first_seen": "2026-12-16T10:00:00Z",
                "last_seen": "2026-12-16T10:01:00Z",
            }
        ],
    }
    document = {
        "tool": "sbx",
        "version": "v0.56.0",
        "args": ["policy", "log", "dotnet10", "--json", "--limit", "20"],
        "exitCode": 0,
        "durationMs": 10,
        "stdout": json.dumps(payload),
        "stderr": "",
        "recordedAt": "2026-12-16T10:00:00Z",
        "redactions": [],
    }
    (records / "policy-log-dotnet10.json").write_text(json.dumps(document), encoding="utf-8")
    fake = FakeSbx(RecordStore(records))

    log = fake.policy_log_for("dotnet10", 200)

    assert len(log.blocked) == 1
    assert log.blocked[0].host == "example.com:443"
    assert log.blocked[0].count == 3


def test_fake_policy_log_for_reads_repo_sandbox_record() -> None:
    fake = _fake()
    probe = fake.policy_log_for("sbxstudio-probe-net", 20)
    assert [entry.host for entry in probe.blocked] == ["example.com:443"]
    assert probe.blocked[0].count == 2
    dotnet = fake.policy_log_for("dotnet10", 20)
    assert dotnet.allowed == [] and dotnet.blocked == []


def test_fake_policy_log_for_falls_back_to_all_sandboxes_record() -> None:
    log = _fake().policy_log_for("other-sandbox", 200)
    assert any(entry.host == "example.com:443" for entry in log.blocked)
