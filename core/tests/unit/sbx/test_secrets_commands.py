"""Команды ключей: аргументы, stdin значения, подделка и записи secret ls."""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest

from sbx_studio.platform.processes import TIMEOUT_NORMAL_S, ProcessResult
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.secrets import (
    CustomSecretSpec,
    SecretsCommands,
    list_secrets_args,
    remove_secret_args,
    set_custom_secret_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError, parse_secrets

REPO_ROOT = Path(__file__).resolve().parents[4]
FIXTURES = REPO_ROOT / "fixtures" / "sbx"
MARKER = "sk-secret-MARKER-1234567890abcdef"


def _spec(**overrides: Any) -> CustomSecretSpec:
    values: dict[str, Any] = {
        "hosts": ("api.example.com", "*.other.io"),
        "env": "API_KEY",
        "headers": ("X-Api-Key", "Authorization"),
        "sandbox": "demo",
        "placeholder": "ph-{rand}",
    }
    values.update(overrides)
    return CustomSecretSpec(**values)


def test_list_and_remove_args() -> None:
    assert list_secrets_args(None) == ["secret", "ls", "--json"]
    assert list_secrets_args("demo") == ["secret", "ls", "--sandbox", "demo", "--json"]
    assert remove_secret_args() == ["secret", "rm"]
    assert remove_secret_args("demo") == ["secret", "rm", "--sandbox", "demo"]


def test_set_custom_args_flags_and_value_stdin_last() -> None:
    args = set_custom_secret_args(_spec())

    assert args == [
        "secret",
        "set-custom",
        "--host",
        "api.example.com",
        "--host",
        "*.other.io",
        "--env",
        "API_KEY",
        "--header",
        "X-Api-Key",
        "--header",
        "Authorization",
        "--sandbox",
        "demo",
        "--placeholder",
        "ph-{rand}",
        "--value-stdin",
    ]
    assert args[-1] == "--value-stdin"
    assert "--value" not in args
    assert "--token" not in args


def test_set_custom_args_without_optionals() -> None:
    spec = CustomSecretSpec(hosts=("api.example.com",), env="API_KEY")
    assert set_custom_secret_args(spec) == [
        "secret",
        "set-custom",
        "--host",
        "api.example.com",
        "--env",
        "API_KEY",
        "--value-stdin",
    ]


class Host(SecretsCommands):
    """Хост-заглушка примеси: записывает аргументы и stdin."""

    def __init__(self, listing: dict[str, Any]) -> None:
        self.listing = listing
        self.run_calls: list[tuple[list[str], bytes | None, float | None]] = []
        self.json_calls: list[tuple[list[str], str]] = []

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = TIMEOUT_NORMAL_S,
        on_output: Any = None,
    ) -> ProcessResult:
        del on_output
        self.run_calls.append((list(args), stdin, timeout))
        return ProcessResult(
            exit_code=0, stdout="Created custom secret ph-1\n", stderr="", duration_ms=1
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
        return self.listing


def _listing() -> dict[str, Any]:
    return {
        "secrets": [],
        "custom_secrets": [
            {
                "scope": "global",
                "targets": ["api.example.com"],
                "env": "API_KEY",
                "placeholder": "ph-global",
                "value": "(stored)",
            },
            {
                "scope": "demo",
                "targets": ["api.example.com"],
                "env": "API_KEY",
                "placeholder": "ph-demo",
                "value": "(stored)",
            },
        ],
        "shadowed_services": [],
        "env_only_count": 0,
    }


def test_set_custom_secret_passes_value_only_via_stdin() -> None:
    host = Host(_listing())
    result = host.set_custom_secret(_spec(), MARKER)

    assert len(host.run_calls) == 1
    args, stdin, timeout = host.run_calls[0]
    assert args == set_custom_secret_args(_spec())
    assert stdin == MARKER.encode("utf-8")
    assert timeout == TIMEOUT_NORMAL_S
    assert MARKER not in " ".join(args)
    assert host.json_calls == [(["secret", "ls", "--sandbox", "demo", "--json"], "secret ls")]
    assert [item.scope for item in result] == ["demo"]
    assert result[0].placeholder == "ph-demo"


def test_set_custom_secret_global_filters_to_global_scope() -> None:
    host = Host(_listing())
    result = host.set_custom_secret(_spec(sandbox=None), MARKER)

    assert host.json_calls == [(["secret", "ls", "--json"], "secret ls")]
    assert [item.scope for item in result] == ["global"]


def test_set_custom_secret_keeps_command_error() -> None:
    class FailingHost(Host):
        def _run(self, *args: Any, **kwargs: Any) -> ProcessResult:
            del args, kwargs
            return ProcessResult(exit_code=1, stdout="", stderr="error: denied", duration_ms=1)

    with pytest.raises(SbxError) as caught:
        FailingHost(_listing()).set_custom_secret(_spec(), MARKER)
    assert caught.value.body.code == "sbx.command_failed"
    assert caught.value.exit_code == 1


def test_fake_lists_secrets_from_record_and_filters_by_sandbox() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))

    listing = fake.list_secrets()
    assert listing.secrets[0].name == "sbxstudio-probe-ch03"
    assert listing.secrets[0].secret == "(stored)"

    filtered = fake.list_secrets("dotnet10")
    assert filtered.secrets == []
    assert filtered.custom_secrets == []
    assert filtered.env_only_count == 0


def test_fake_sandbox_filter_with_custom_record(tmp_path: Path) -> None:
    record = {
        "tool": "sbx",
        "version": "v0.56.0",
        "args": ["secret", "ls", "--json"],
        "exitCode": 0,
        "durationMs": 10,
        "stdout": json.dumps(_listing()),
        "stderr": "",
        "recordedAt": "2026-12-14T16:00:00Z",
        "redactions": [],
    }
    (tmp_path / "secret-ls.json").write_text(json.dumps(record), encoding="utf-8")
    fake = FakeSbx(RecordStore(tmp_path))

    assert [item.scope for item in fake.list_secrets().custom_secrets] == ["global", "demo"]
    assert [item.scope for item in fake.list_secrets("demo").custom_secrets] == ["demo"]


def test_fake_changing_command_has_no_record_and_no_value() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))

    with pytest.raises(SbxError) as caught:
        fake.set_custom_secret(_spec(), MARKER)

    assert caught.value.body.code == "sbx.demo_no_record"
    args = caught.value.body.params["args"]
    assert isinstance(args, list)
    assert MARKER not in " ".join(str(item) for item in args)
    assert args[-1] == "--value-stdin"


def test_client_mixin_exposes_protocol_methods() -> None:
    for name in ("list_secrets", "set_custom_secret"):
        assert hasattr(SecretsCommands, name)
        assert hasattr(SbxClient, name)
        assert hasattr(FakeSbx, name)


def test_parse_secrets_reads_custom_mask_from_secret_field() -> None:
    """CLI печатает маску значения пользовательского ключа в поле `secret` (проба 16.12.2026)."""
    payload = {
        "secrets": [],
        "custom_secrets": [
            {
                "scope": "global",
                "targets": ["probe-a.invalid"],
                "env": "SBXSTUDIO_PROBE_A",
                "placeholder": "sbx-cs-abc",
                "secret": "sbxstu******...******7e20",
                "header_binding": "default",
            },
            {"scope": "global", "env": "LEGACY", "placeholder": "ph", "value": "va******ue"},
        ],
        "shadowed_services": [],
        "env_only_count": 0,
    }
    listing = parse_secrets(payload)
    assert listing.custom_secrets[0].value == "sbxstu******...******7e20"
    assert listing.custom_secrets[1].value == "va******ue"
