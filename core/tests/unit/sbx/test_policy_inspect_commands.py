"""Команды проверки «что если», подробностей и профилей: аргументы, код выхода 1, подделка.

``policy check`` выходит с кодом 1 при отказе — это результат, а не сбой;
``policy inspect`` с кодом 1 и текстом ``policy or rule not found`` — «не найдено».
Прочие ненулевые коды — ``SbxError``. Демо: ответы по записям, для прочих целей
отказ по умолчанию по образцу записи, карточки правил — из записи списка.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.platform.processes import ProcessResult, ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.policy_inspect import (
    policy_check_args,
    policy_inspect_args,
    policy_profiles_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"

ALLOWED_RULE_ID = "947762e6-3ce6-4bb5-88ec-6960d49b36f5"
LISTED_RULE_ID = "ce4e494a-80c0-46b7-a7c6-52c1da45530e"


def _fake(scenario: str | None = None) -> FakeSbx:
    return FakeSbx(RecordStore(FIXTURES), scenario=scenario)


def test_arg_builders_match_records() -> None:
    """Аргументы команд — контракт с записями fixtures/sbx: не менять молча."""
    assert policy_check_args("network", "api.openai.com") == [
        "policy",
        "check",
        "network",
        "--json",
        "api.openai.com",
    ]
    assert policy_check_args("network", "api.nuget.org", sandbox="dotnet10") == [
        "policy",
        "check",
        "network",
        "--json",
        "--sandbox",
        "dotnet10",
        "api.nuget.org",
    ]
    assert policy_check_args("network", "host.example", protocol="udp") == [
        "policy",
        "check",
        "network",
        "--json",
        "--protocol",
        "udp",
        "host.example",
    ]
    assert policy_check_args("http", "https://x.example/v1", method="POST") == [
        "policy",
        "check",
        "http",
        "--json",
        "--method",
        "POST",
        "https://x.example/v1",
    ]
    assert policy_inspect_args(ALLOWED_RULE_ID) == [
        "policy",
        "inspect",
        ALLOWED_RULE_ID,
        "--json",
    ]
    assert policy_profiles_args() == ["policy", "profile", "ls", "--json"]


# --- подделка (демо-режим) ---------------------------------------------------


def test_fake_check_reads_recorded_deny() -> None:
    """Записанный отказ: код выхода 1 в записи — законный результат, не сбой."""
    answer = _fake().policy_check("network", "api.openai.com")
    assert answer.allowed is False
    assert answer.deny_kind == "implicit"
    assert answer.context == "global"
    assert answer.target == "api.openai.com:443"
    assert answer.resource_value == "api.openai.com:443"
    assert answer.rule is None


def test_fake_check_reads_recorded_allow() -> None:
    answer = _fake().policy_check("network", "api.nuget.org", sandbox="dotnet10")
    assert answer.allowed is True
    assert answer.rule == ALLOWED_RULE_ID
    assert answer.context == "sandbox:dotnet10"


def test_fake_check_reads_recorded_http() -> None:
    answer = _fake().policy_check("http", "https://api.openai.com/v1/models")
    assert answer.type == "http"
    assert answer.method == "GET"
    assert answer.target == "https://api.openai.com:443/v1/models"
    assert answer.allowed is False


def test_fake_check_default_deny_for_unrecorded_target() -> None:
    """Нет записи для цели: отказ по умолчанию по образцу глобальной записи."""
    answer = _fake().policy_check("network", "fresh.example:8443")
    assert answer.allowed is False
    assert answer.deny_kind == "implicit"
    assert answer.context == "global"
    assert answer.target == "fresh.example:8443"
    assert answer.resource_value == "fresh.example:8443"
    assert answer.rule is None


def test_fake_check_default_deny_adds_port_to_bare_host() -> None:
    """Голому хосту демо ставит порт 443 — так отвечает настоящий CLI (записи: `host:443`)."""
    answer = _fake().policy_check("network", "api.openai.com")
    assert answer.target == "api.openai.com:443"
    assert answer.resource_value == "api.openai.com:443"


def test_fake_check_default_deny_substitutes_sandbox_and_http_method() -> None:
    in_sandbox = _fake().policy_check("network", "fresh.example", sandbox="demo")
    assert in_sandbox.context == "sandbox:demo"
    http = _fake().policy_check("http", "https://fresh.example/v1")
    assert http.type == "http"
    assert http.method == "GET"
    assert http.context == "global"


def test_fake_check_scenario_failure_is_error() -> None:
    """Сценарий сбоя подделки — ошибка вызова, а не отказ проверки."""
    with pytest.raises(SbxError) as excinfo:
        _fake("exit-125").policy_check("network", "api.openai.com")
    assert excinfo.value.body.code == "sbx.command_failed"
    assert excinfo.value.exit_code == 125


def test_fake_inspect_reads_recorded_rule() -> None:
    answer = _fake().policy_inspect(ALLOWED_RULE_ID)
    assert answer is not None
    assert answer.selected == "rule"
    assert answer.rules[0].remove_command is not None
    assert answer.rules[0].sandbox_id == "dotnet10"


def test_fake_inspect_builds_card_from_policy_ls_record() -> None:
    """Отдельной записи inspect нет: карточка собирается из правила записи списка."""
    answer = _fake().policy_inspect(LISTED_RULE_ID)
    assert answer is not None
    assert answer.selected == "rule"
    assert answer.rules[0].id == LISTED_RULE_ID
    assert answer.rules[0].resources == ["pypi.org:443"]
    assert answer.rules[0].remove_command is None


def test_fake_inspect_unknown_rule_is_none() -> None:
    assert _fake().policy_inspect("no-such-rule") is None


def test_fake_profiles_from_record() -> None:
    profiles = _fake().policy_profiles()
    assert profiles.profiles == []
    assert profiles.rules_unavailable is False


# --- терпимые парсеры --------------------------------------------------------


def test_parse_policy_check_defaults_and_governance() -> None:
    from sbx_studio.sbx.parsers import parse_policy_check

    answer = parse_policy_check({"allowed": True, "governance": {"active": True}}, raw="")
    assert answer.allowed is True
    assert answer.governance_active is True
    assert answer.deny_kind is None
    assert answer.target == ""
    bare = parse_policy_check({"allowed": False}, raw="")
    assert bare.governance_active is None


def test_parse_policy_profiles_reads_alternative_field_names() -> None:
    """Форма элемента профиля живьём не записана: разбор по вариантам имён."""
    from sbx_studio.sbx.parsers import parse_policy_profiles

    payload = {
        "profiles": [
            {
                "profile": "balanced",
                "is_selected": True,
                "editable": False,
                "rules": [
                    {
                        "policy": "remote",
                        "source": "cloud",
                        "layer": "managed",
                        "decision": "allow",
                        "resourceType": "net:domain",
                    }
                ],
            }
        ],
        "policy_rules_unavailable": True,
    }
    parsed = parse_policy_profiles(payload, raw="")
    assert parsed.rules_unavailable is True
    assert len(parsed.profiles) == 1
    profile = parsed.profiles[0]
    assert profile.name == "balanced"
    assert profile.selected is True
    assert profile.editable is False
    assert profile.policies[0].name == "remote"
    assert profile.policies[0].origin == "cloud"
    assert profile.policies[0].resource_type == "net:domain"


def test_parse_policy_rules_reads_http_rule_fields() -> None:
    """Расширенное правило http: метод, путь и параметры читаются из вариантов имён."""
    from sbx_studio.sbx.parsers import parse_policy_rules

    payload = {
        "rules": [
            {
                "id": "http-1",
                "resource_type": "http",
                "decision": "allow",
                "resources": ["api.example.com"],
                "editable": True,
                "sandbox_id": "web",
                "http_method": "GET",
                "http_path": "/v1/models",
                "http_query": ["limit=10"],
            }
        ]
    }
    parsed = parse_policy_rules(payload, raw="")
    rule = parsed.rules[0]
    assert rule.http_method == "GET"
    assert rule.http_path == "/v1/models"
    assert rule.http_query == ["limit=10"]
    network = parse_policy_rules({"rules": [{"id": "net-1"}]}, raw="").rules[0]
    assert network.http_method is None
    assert network.http_query == []


# --- настоящий клиент --------------------------------------------------------


class _FakeHandle:
    def __init__(self, result: ProcessResult) -> None:
        self._result = result
        self.finished = False
        self.cancelled = False

    def wait(self, timeout: float | None = None) -> ProcessResult:
        self.finished = True
        return self._result

    def cancel(self) -> None:
        self.cancelled = True


class _ScriptRunner:
    """Подмена runner: сценарий превращает аргументы в результат процесса."""

    def __init__(self, script: Callable[[list[str]], ProcessResult]) -> None:
        self._script = script
        self.calls: list[list[str]] = []

    def start(self, args: Sequence[str], **_kwargs: object) -> _FakeHandle:
        self.calls.append(list(args))
        return _FakeHandle(self._script(list(args)))


def _client(script: Callable[[list[str]], ProcessResult]) -> tuple[SbxClient, _ScriptRunner]:
    runner = _ScriptRunner(script)
    return SbxClient(runner=cast(ProcessRunner, runner), executable="sbx"), runner


def _result(exit_code: int, stdout: str = "", stderr: str = "") -> ProcessResult:
    return ProcessResult(exit_code=exit_code, stdout=stdout, stderr=stderr, duration_ms=1)


def _json_result(exit_code: int, payload: dict[str, object]) -> ProcessResult:
    return _result(exit_code, stdout=json.dumps(payload))


def test_client_check_exit_one_is_deny_result() -> None:
    """Код выхода 1 при отказе проверки — ответ, а не ошибка вызова."""
    client, runner = _client(
        lambda args: _json_result(1, {"allowed": False, "deny_kind": "implicit", "target": "h:443"})
    )
    answer = client.policy_check("network", "h.example")
    assert answer.allowed is False
    assert answer.deny_kind == "implicit"
    assert runner.calls == [["sbx", "policy", "check", "network", "--json", "h.example"]]


def test_client_check_exit_zero_is_allow_result() -> None:
    client, _ = _client(lambda args: _json_result(0, {"allowed": True, "rule": "r-1"}))
    assert client.policy_check("network", "h.example").rule == "r-1"


def test_client_check_other_exit_code_is_error() -> None:
    client, _ = _client(lambda args: _result(125, stderr="error: daemon unavailable"))
    with pytest.raises(SbxError) as excinfo:
        client.policy_check("network", "h.example")
    assert excinfo.value.body.code == "sbx.command_failed"
    assert excinfo.value.exit_code == 125


def test_client_check_cancelled_is_error() -> None:
    client, _ = _client(
        lambda args: ProcessResult(
            exit_code=None, stdout="", stderr="", duration_ms=0, cancelled=True
        )
    )
    with pytest.raises(SbxError) as excinfo:
        client.policy_check("network", "h.example")
    assert excinfo.value.body.code == "sbx.cancelled"


def test_client_inspect_parses_answer() -> None:
    payload: dict[str, object] = {
        "selected": "rule",
        "policy": {"name": "p-1", "id": "p-1"},
        "rules": [{"id": "r-1", "decision": "allow", "editable": True}],
    }
    client, runner = _client(lambda args: _json_result(0, payload))
    answer = client.policy_inspect("r-1")
    assert answer is not None
    assert answer.policy_name == "p-1"
    assert answer.rules[0].id == "r-1"
    assert runner.calls == [["sbx", "policy", "inspect", "r-1", "--json"]]


def test_client_inspect_not_found_returns_none() -> None:
    """Код 1 с текстом «policy or rule not found» — нет ни правила, ни политики."""
    client, _ = _client(lambda args: _result(1, stderr="error: policy or rule not found: local\n"))
    assert client.policy_inspect("local") is None


def test_client_inspect_other_exit_one_is_error() -> None:
    client, _ = _client(lambda args: _result(1, stderr="error: daemon unavailable"))
    with pytest.raises(SbxError) as excinfo:
        client.policy_inspect("r-1")
    assert excinfo.value.body.code == "sbx.command_failed"


def test_client_profiles_parses_payload() -> None:
    client, _ = _client(
        lambda args: _json_result(0, {"profiles": [], "policy_rules_unavailable": False})
    )
    profiles = client.policy_profiles()
    assert profiles.profiles == []
    assert profiles.rules_unavailable is False
