"""Команды ключей: аргументы, stdin значения, подделка и записи secret ls (NFR-PRV-02)."""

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
    RegistrySecretSpec,
    SecretsCommands,
    ServiceSecretSpec,
    list_secrets_args,
    remove_registry_secret_args,
    remove_secret_args,
    service_is_stored,
    set_custom_secret_args,
    set_registry_secret_args,
    set_service_oauth_args,
    set_service_secret_args,
    validate_registry_host,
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


def _registry_spec(**overrides: Any) -> RegistrySecretSpec:
    values: dict[str, Any] = {
        "registry": "registry.example.com:5000",
        "username": "deploy",
        "force": True,
    }
    values.update(overrides)
    return RegistrySecretSpec(**values)


def test_list_and_remove_args() -> None:
    assert list_secrets_args(None) == ["secret", "ls", "--json"]
    assert list_secrets_args("demo") == ["secret", "ls", "--sandbox", "demo", "--json"]
    assert remove_secret_args() == ["secret", "rm"]
    assert remove_secret_args("demo") == ["secret", "rm", "--sandbox", "demo"]


def test_registry_secret_args_flags_and_password_stdin_last() -> None:
    args = set_registry_secret_args(_registry_spec())

    assert args == [
        "secret",
        "set",
        "--registry",
        "registry.example.com:5000",
        "--username",
        "deploy",
        "--force",
        "--password-stdin",
    ]
    assert args[-1] == "--password-stdin"
    assert "--token" not in args
    assert "--oauth" not in args
    assert set_registry_secret_args(RegistrySecretSpec(registry="ghcr.io")) == [
        "secret",
        "set",
        "--registry",
        "ghcr.io",
        "--password-stdin",
    ]
    assert remove_registry_secret_args("ghcr.io") == [
        "secret",
        "rm",
        "--registry",
        "ghcr.io",
        "--force",
    ]


@pytest.mark.parametrize(
    "host",
    ["ghcr.io", "localhost", "localhost:5000", "127.0.0.1:8083", "registry.local:65535"],
)
def test_registry_host_validation_accepts_valid_hosts(host: str) -> None:
    assert validate_registry_host(host) == host
    assert set_registry_secret_args(RegistrySecretSpec(registry=host)) == [
        "secret",
        "set",
        "--registry",
        host,
        "--password-stdin",
    ]
    assert remove_registry_secret_args(host) == ["secret", "rm", "--registry", host, "--force"]


@pytest.mark.parametrize(
    "host",
    [
        "",
        " ",
        "ghcr.io ",
        " ghcr.io",
        "bad host",
        "https://ghcr.io",
        "ghcr.io/path",
        "ghcr.io\\path",
        "ghcr.io\n",
        "ghcr.io\t",
        ":5000",
        "ghcr.io:",
        "ghcr.io:0",
        "ghcr.io:65536",
        "ghcr.io:99999",
        "ghcr.io:abc",
        "ghcr.io:-1",
        "ghcr.io:123456",
        "ghcr.io:5000:6000",
    ],
)
def test_registry_host_validation_rejects_bad_values(host: str) -> None:
    with pytest.raises(SbxError) as caught:
        validate_registry_host(host)
    assert caught.value.body.code == "store.endpoint_invalid"
    assert caught.value.body.params == {"value": host}

    with pytest.raises(SbxError) as set_error:
        set_registry_secret_args(RegistrySecretSpec(registry=host))
    assert set_error.value.body.code == "store.endpoint_invalid"
    assert set_error.value.body.params == {"value": host}

    with pytest.raises(SbxError) as remove_error:
        remove_registry_secret_args(host)
    assert remove_error.value.body.code == "store.endpoint_invalid"
    assert remove_error.value.body.params == {"value": host}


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


def test_set_custom_args_with_sources_keeps_value_stdin_last() -> None:
    spec = CustomSecretSpec(
        hosts=("api.example.com",),
        env="API_KEY",
        command="gh auth token",
    )
    args = set_custom_secret_args(spec)
    assert args[-3:] == ["--command", "gh auth token", "--value-stdin"]
    assert args[-1] == "--value-stdin"

    ref_spec = CustomSecretSpec(
        hosts=("api.example.com",),
        env="API_KEY",
        ref="op://Private/Anthropic/api-key",
        refresh="55m",
    )
    ref_args = set_custom_secret_args(ref_spec)
    assert ref_args[-5:] == [
        "--ref",
        "op://Private/Anthropic/api-key",
        "--refresh",
        "55m",
        "--value-stdin",
    ]


def _service_spec(**overrides: Any) -> ServiceSecretSpec:
    values: dict[str, Any] = {"service": "anthropic"}
    values.update(overrides)
    return ServiceSecretSpec(**values)


def test_set_service_args_plain_value_has_no_stdin_flag() -> None:
    # Значение сервисного ключа идёт стандартным вводом без флага (справка CLI).
    assert set_service_secret_args(_service_spec()) == ["secret", "set", "anthropic"]


def test_set_service_args_scope_force_and_sources() -> None:
    assert set_service_secret_args(_service_spec(sandbox="demo")) == [
        "secret",
        "set",
        "anthropic",
        "--sandbox",
        "demo",
    ]
    assert set_service_secret_args(_service_spec(force=True)) == [
        "secret",
        "set",
        "anthropic",
        "--force",
    ]
    args = set_service_secret_args(
        _service_spec(
            force=True,
            command="gh auth token",
            ref="arn:aws:secretsmanager:us-west-2:123456789012:secret:key",
            refresh="on-demand",
        )
    )
    assert args == [
        "secret",
        "set",
        "anthropic",
        "--force",
        "--command",
        "gh auth token",
        "--ref",
        "arn:aws:secretsmanager:us-west-2:123456789012:secret:key",
        "--refresh",
        "on-demand",
    ]
    assert "--token" not in args
    assert "--value-stdin" not in args
    assert "--oauth" not in args


def test_set_service_oauth_args_only_openai() -> None:
    assert set_service_oauth_args("openai") == ["secret", "set", "openai", "--oauth"]


def _service_listing() -> dict[str, Any]:
    return {
        "secrets": [
            {"scope": "global", "type": "service", "name": "anthropic", "secret": "(stored)"},
            {"scope": "demo", "type": "service", "name": "github", "secret": "(stored)"},
            {"scope": "global", "type": "registry", "name": "ghcr.io", "secret": "(stored)"},
        ],
        "custom_secrets": [],
        "shadowed_services": [],
        "env_only_count": 0,
    }


def test_service_is_stored_checks_type_scope_and_name() -> None:
    from sbx_studio.sbx.parsers import parse_secrets

    listing = parse_secrets(_service_listing())
    assert service_is_stored(listing, "anthropic") is True
    assert service_is_stored(listing, "github") is False  # только в области demo
    assert service_is_stored(listing, "github", "demo") is True
    assert service_is_stored(listing, "ghcr.io") is False  # type не service
    assert service_is_stored(listing, "mistral") is False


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


def test_set_service_secret_passes_value_only_via_stdin() -> None:
    host = Host(_service_listing())
    host.set_service_secret(_service_spec(sandbox="demo", force=True), MARKER)

    assert len(host.run_calls) == 1
    args, stdin, timeout = host.run_calls[0]
    assert args == set_service_secret_args(_service_spec(sandbox="demo", force=True))
    assert stdin == MARKER.encode("utf-8")
    assert timeout == TIMEOUT_NORMAL_S
    assert MARKER not in " ".join(args)
    assert host.json_calls == []


def test_set_service_secret_source_command_sends_no_stdin() -> None:
    host = Host(_service_listing())
    host.set_service_secret(_service_spec(command="gh auth token"), None)

    args, stdin, _timeout = host.run_calls[0]
    assert "--command" in args
    assert stdin is None


def test_set_service_secret_keeps_command_error() -> None:
    class FailingHost(Host):
        def _run(self, *args: Any, **kwargs: Any) -> ProcessResult:
            del args, kwargs
            return ProcessResult(exit_code=1, stdout="", stderr="error: denied", duration_ms=1)

    with pytest.raises(SbxError) as caught:
        FailingHost(_service_listing()).set_service_secret(_service_spec(), MARKER)
    body = caught.value.body
    assert body.code == "sbx.command_failed"
    assert MARKER not in body.technical
    assert MARKER not in str(body.params)


def test_set_registry_secret_passes_value_only_via_stdin() -> None:
    host = Host(_listing())
    host.set_registry_secret(_registry_spec(), MARKER)

    assert len(host.run_calls) == 1
    args, stdin, timeout = host.run_calls[0]
    assert args == set_registry_secret_args(_registry_spec())
    assert stdin == MARKER.encode("utf-8")
    assert timeout == TIMEOUT_NORMAL_S
    assert MARKER not in " ".join(args)
    assert host.json_calls == []


def test_set_registry_secret_error_keeps_code_and_no_value() -> None:
    class FailingHost(Host):
        def _run(self, *args: Any, **kwargs: Any) -> ProcessResult:
            del args, kwargs
            return ProcessResult(exit_code=1, stdout="", stderr="error: denied", duration_ms=1)

    with pytest.raises(SbxError) as caught:
        FailingHost(_listing()).set_registry_secret(_registry_spec(), MARKER)
    body = caught.value.body
    assert body.code == "sbx.command_failed"
    assert caught.value.exit_code == 1
    assert MARKER not in body.technical
    assert MARKER not in str(body.params)
    assert body.params["args"] == set_registry_secret_args(_registry_spec())


def test_registry_secret_validates_host_before_run() -> None:
    host = Host(_listing())
    with pytest.raises(SbxError) as caught:
        host.set_registry_secret(RegistrySecretSpec(registry="https://ghcr.io"), MARKER)
    assert caught.value.body.code == "store.endpoint_invalid"
    assert host.run_calls == []
    assert host.json_calls == []

    with pytest.raises(SbxError) as removed:
        host.remove_registry_secret("ghcr.io/path")
    assert removed.value.body.code == "store.endpoint_invalid"
    assert host.run_calls == []


def test_remove_registry_secret_uses_force_and_reports_failure() -> None:
    host = Host(_listing())
    host.remove_registry_secret("ghcr.io")
    assert host.run_calls == [
        (["secret", "rm", "--registry", "ghcr.io", "--force"], None, TIMEOUT_NORMAL_S)
    ]
    assert host.json_calls == []

    class FailingHost(Host):
        def _run(self, *args: Any, **kwargs: Any) -> ProcessResult:
            del args, kwargs
            return ProcessResult(exit_code=2, stdout="", stderr="error: denied", duration_ms=1)

    with pytest.raises(SbxError) as caught:
        FailingHost(_listing()).remove_registry_secret("ghcr.io")
    assert caught.value.body.code == "sbx.command_failed"
    assert caught.value.exit_code == 2
    assert "ghcr.io" not in caught.value.body.technical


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


def test_fake_registry_commands_have_no_record_and_no_value() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))

    with pytest.raises(SbxError) as caught:
        fake.set_registry_secret(_registry_spec(), MARKER)

    assert caught.value.body.code == "sbx.demo_no_record"
    args = caught.value.body.params["args"]
    assert isinstance(args, list)
    assert args == set_registry_secret_args(_registry_spec())
    assert MARKER not in " ".join(str(item) for item in args)
    assert MARKER not in caught.value.body.technical

    with pytest.raises(SbxError) as removed:
        fake.remove_registry_secret("ghcr.io")
    assert removed.value.body.code == "sbx.demo_no_record"
    assert removed.value.body.params["args"] == [
        "secret",
        "rm",
        "--registry",
        "ghcr.io",
        "--force",
    ]


def test_fake_service_secret_has_no_record_and_no_value() -> None:
    fake = FakeSbx(RecordStore(FIXTURES))

    with pytest.raises(SbxError) as caught:
        fake.set_service_secret(_service_spec(sandbox="demo", force=True), MARKER)

    assert caught.value.body.code == "sbx.demo_no_record"
    args = caught.value.body.params["args"]
    assert isinstance(args, list)
    assert args == set_service_secret_args(_service_spec(sandbox="demo", force=True))
    assert MARKER not in " ".join(str(item) for item in args)
    assert MARKER not in caught.value.body.technical


def test_client_mixin_exposes_protocol_methods() -> None:
    for name in (
        "list_secrets",
        "set_custom_secret",
        "set_service_secret",
        "set_registry_secret",
        "remove_registry_secret",
    ):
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
