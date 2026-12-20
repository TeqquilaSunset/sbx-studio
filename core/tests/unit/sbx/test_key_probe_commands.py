"""Команды проверки ключа и разовой переменной: аргументы, сценарий, разбор (T-3.8.8, T-3.8.1/6)."""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path

import pytest

from sbx_studio.platform.processes import OutputCallback, ProcessResult
from sbx_studio.sbx.commands.sandboxes import (
    PROBE_ENV_VAR,
    PROBE_EXIT_NO_CURL,
    PROBE_EXIT_NO_ENV,
    PROBE_HEADER_VAR,
    PROBE_URL_VAR,
    SandboxCommandResult,
    SandboxesCommands,
    SandboxesFake,
    SandboxProbeResult,
    key_probe_args,
    key_probe_script,
    parse_key_probe,
    sandbox_exec_env_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError


def test_exec_env_args_prefix_only_for_one_command() -> None:
    """Разовые переменные (FR-ENV-06): префикс ``env K=V`` перед командой, имена по порядку."""
    assert sandbox_exec_env_args("sb", {"B": "2", "A": "1"}, ["printenv"]) == [
        "exec",
        "sb",
        "--",
        "env",
        "A=1",
        "B=2",
        "printenv",
    ]
    assert sandbox_exec_env_args("sb", {}, ["true"]) == ["exec", "sb", "--", "env", "true"]


def test_key_probe_script_matches_contract() -> None:
    """Сценарий по контракту: код 4 без curl, код 3 без переменной, значение подставляет sh."""
    assert key_probe_script(header=None, env=None, with_body=False) == (
        "command -v curl >/dev/null 2>&1 || exit 4; "
        'curl -sS -o /dev/null -w "%{http_code}" --max-time 15 "$SBX_STUDIO_URL"'
    )
    assert key_probe_script(header="Authorization: Bearer", env="API_KEY", with_body=False) == (
        "command -v curl >/dev/null 2>&1 || exit 4; "
        '[ -n "$(printenv "$SBX_STUDIO_ENV")" ] || exit 3; '
        'curl -sS -o /dev/null -w "%{http_code}" --max-time 15 '
        '-H "$SBX_STUDIO_HEADER $(printenv "$SBX_STUDIO_ENV")" "$SBX_STUDIO_URL"'
    )
    assert key_probe_script(header="X-Api-Key:", env="K", with_body=True) == (
        "command -v curl >/dev/null 2>&1 || exit 4; "
        '[ -n "$(printenv "$SBX_STUDIO_ENV")" ] || exit 3; '
        'curl -sS -w "\\n%{http_code}" --max-time 15 '
        '-H "$SBX_STUDIO_HEADER $(printenv "$SBX_STUDIO_ENV")" "$SBX_STUDIO_URL"'
    )


def test_key_probe_args_one_off_variables() -> None:
    """Аргументы команды проверки: разовые переменные — только адрес, схема и имя переменной."""
    args = key_probe_args(
        "demo",
        url="https://ai.example.test/v1/models",
        header="Authorization: Bearer",
        env="API_KEY",
        with_body=False,
    )
    assert args[:3] == ["exec", "demo", "--"]
    assert args[3] == "env"
    assert f"{PROBE_URL_VAR}=https://ai.example.test/v1/models" in args
    assert f"{PROBE_HEADER_VAR}=Authorization: Bearer" in args
    assert f"{PROBE_ENV_VAR}=API_KEY" in args
    assert args[-3:-1] == ["sh", "-c"]
    script = args[-1]
    assert "printenv" in script
    # Значение ключа в аргументах процесса не появляется в принципе.
    assert "sk-" not in json.dumps(args)

    minimal = key_probe_args("demo", url="https://x.test/", header=None, env=None, with_body=False)
    assert PROBE_HEADER_VAR not in json.dumps(minimal)
    assert PROBE_ENV_VAR not in json.dumps(minimal)


def test_parse_key_probe_status_body_and_skips() -> None:
    """Разбор вывода: последняя строка — статус; при with_body остальное — тело."""
    plain = parse_key_probe(
        SandboxCommandResult(exit_code=0, stdout="200\n", stderr=""), with_body=False
    )
    assert plain == SandboxProbeResult(exit_code=0, http_code=200, body=None)

    with_body = parse_key_probe(
        SandboxCommandResult(exit_code=0, stdout='{"data": [{"id": "m"}]}\n200\n', stderr=""),
        with_body=True,
    )
    assert with_body is not None
    assert with_body.http_code == 200
    assert with_body.body == '{"data": [{"id": "m"}]}'

    # Сетевой сбой curl: 000 превращается в 0 (имя не разрешается).
    unresolved = parse_key_probe(
        SandboxCommandResult(exit_code=6, stdout="000", stderr="could not resolve host"),
        with_body=False,
    )
    assert unresolved.http_code == 0

    # Коды выхода сценария: запрос не выполнялся — статуса и тела нет.
    no_env = parse_key_probe(
        SandboxCommandResult(exit_code=PROBE_EXIT_NO_ENV, stdout="", stderr=""), with_body=False
    )
    assert no_env == SandboxProbeResult(exit_code=3, http_code=None, body=None)
    no_curl = parse_key_probe(
        SandboxCommandResult(exit_code=PROBE_EXIT_NO_CURL, stdout="", stderr=""), with_body=True
    )
    assert no_curl == SandboxProbeResult(exit_code=4, http_code=None, body=None)

    # Статус не число (пустой вывод) — статуса нет, но код выхода сохранён.
    broken = parse_key_probe(
        SandboxCommandResult(exit_code=1, stdout="", stderr="boom"), with_body=False
    )
    assert broken.http_code is None
    assert broken.exit_code == 1


class _Host(SandboxesCommands):
    """Хост с записью аргументов: результаты выдаются по очереди."""

    def __init__(self, results: list[ProcessResult]) -> None:
        self.results = list(results)
        self.calls: list[list[str]] = []
        self.timeouts: list[float | None] = []

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = None,
        on_output: OutputCallback | None = None,
    ) -> ProcessResult:
        del stdin, on_output
        self.calls.append(list(args))
        self.timeouts.append(timeout)
        return self.results.pop(0)


def _result(exit_code: int | None, stdout: str = "", stderr: str = "") -> ProcessResult:
    return ProcessResult(exit_code=exit_code, stdout=stdout, stderr=stderr, duration_ms=1)


def test_commands_probe_parses_output_and_uses_probe_timeout() -> None:
    host = _Host([_result(0, "401\n", "")])
    probe = host.sandbox_key_probe(
        "demo",
        url="https://ai.example.test/v1/models",
        header="Authorization: Bearer",
        env="API_KEY",
        with_body=False,
    )
    assert probe == SandboxProbeResult(exit_code=0, http_code=401, body=None)
    assert host.calls[0] == key_probe_args(
        "demo",
        url="https://ai.example.test/v1/models",
        header="Authorization: Bearer",
        env="API_KEY",
        with_body=False,
    )
    # Таймаут и отмена — как у sandbox_curl (TLS_PROBE_TIMEOUT_S).
    assert host.timeouts == [25.0]


def test_commands_probe_exit_codes_three_and_four() -> None:
    no_curl = _Host([_result(4, "", "")]).sandbox_key_probe(
        "demo", url="https://x.test/", header=None, env=None, with_body=False
    )
    assert no_curl.exit_code == 4
    assert no_curl.http_code is None
    no_env = _Host([_result(3, "", "")]).sandbox_key_probe(
        "demo", url="https://x.test/", header="Authorization: Bearer", env="API_KEY", with_body=True
    )
    assert no_env.exit_code == 3
    assert no_env.http_code is None
    assert no_env.body is None


def test_commands_probe_cancel_and_timeout_raise() -> None:
    cancelled = ProcessResult(exit_code=None, stdout="", stderr="", duration_ms=1, cancelled=True)
    with pytest.raises(SbxError) as caught_cancel:
        _Host([cancelled]).sandbox_key_probe(
            "demo", url="https://x.test/", header=None, env=None, with_body=False
        )
    assert caught_cancel.value.body.code == "sbx.cancelled"

    timed_out = ProcessResult(exit_code=None, stdout="", stderr="", duration_ms=1, timed_out=True)
    with pytest.raises(SbxError) as caught_timeout:
        _Host([timed_out]).sandbox_key_probe(
            "demo", url="https://x.test/", header=None, env=None, with_body=False
        )
    assert caught_timeout.value.body.code == "sbx.timeout"


def test_one_off_variables_do_not_leak_into_next_command() -> None:
    """FR-ENV-06: переменные есть только в аргументах команды проверки, не следующей."""
    host = _Host([_result(0, "200\n", ""), _result(0, "value\n", "")])
    first = host.sandbox_key_probe(
        "demo",
        url="https://ai.example.test/v1/models",
        header="Authorization: Bearer",
        env="API_KEY",
        with_body=False,
    )
    assert first.http_code == 200
    # Следующая команда — чтение переменной песочницы: ровно printenv, без префикса env
    # и без разовых переменных проверки.
    value = host.sandbox_env_value("demo", PROBE_URL_VAR)
    assert value == "value"
    assert len(host.calls) == 2
    assert host.calls[1] == ["exec", "demo", "--", "printenv", PROBE_URL_VAR]


def test_fake_probe_verdict_by_sandbox_name(tmp_path: Path) -> None:
    """Демо-подделка: вердикт по имени песочницы, тело — демо-модели."""
    fake = SandboxesFake()
    ok = fake.sandbox_key_probe(
        "demo-tls", url="https://x.test/v1/models", header=None, env=None, with_body=False
    )
    assert ok == SandboxProbeResult(exit_code=0, http_code=200, body=None)
    assert (
        fake.sandbox_key_probe(
            "my-badkey-1", url="u", header=None, env=None, with_body=False
        ).http_code
        == 401
    )
    assert (
        fake.sandbox_key_probe(
            "closednet", url="u", header=None, env=None, with_body=False
        ).http_code
        == 403
    )
    assert (
        fake.sandbox_key_probe("nodns", url="u", header=None, env=None, with_body=False).http_code
        == 0
    )
    with_body = fake.sandbox_key_probe("demo-tls", url="u", header=None, env=None, with_body=True)
    assert with_body.http_code == 200
    assert with_body.body is not None
    payload = json.loads(with_body.body)
    assert [item["id"] for item in payload["data"]] == ["demo-model-a", "demo-model-b"]

    fake_sbx = FakeSbx(RecordStore(tmp_path))
    assert (
        fake_sbx.sandbox_key_probe(
            "demo", url="u", header=None, env=None, with_body=False
        ).http_code
        == 200
    )
