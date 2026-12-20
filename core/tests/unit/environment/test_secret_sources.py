"""Источники ключа и импорт: разрешение источника, окружение, разбор файла."""

from __future__ import annotations

from typing import Any

import pytest

from sbx_studio.environment.secret_sources import (
    ImportEntry,
    apply_import_statuses,
    check_import_size,
    env_candidates,
    parse_import_file,
    preview_import_file,
    require_import_entries,
    resolve_source,
)
from sbx_studio.sbx.models import CustomSecretInfo, SecretsList
from sbx_studio.shared.problems import CodeError

ENVIRON = {
    "OPENAI_API_KEY": "sk-test-openai",
    "GITHUB_TOKEN": "ghp-test-github",
    "UNRELATED": "value",
}


def test_resolve_value_source_takes_body_value() -> None:
    resolved = resolve_source(source="value", value="sk-test", environ=ENVIRON)
    assert resolved.kind == "value"
    assert resolved.value == "sk-test"
    assert resolved.command is None and resolved.ref is None and resolved.refresh is None


def test_resolve_env_source_reads_core_process_environment() -> None:
    resolved = resolve_source(
        source="env", value=None, source_name="OPENAI_API_KEY", environ=ENVIRON
    )
    assert resolved.kind == "env"
    assert resolved.value == "sk-test-openai"


def test_resolve_env_source_missing_variable_is_unavailable() -> None:
    with pytest.raises(CodeError) as caught:
        resolve_source(source="env", source_name="MISSING_KEY", environ=ENVIRON)
    assert caught.value.body.code == "secret.source_unavailable"
    assert caught.value.body.params == {"name": "MISSING_KEY"}


def test_resolve_command_and_ref_sources_go_to_cli_arguments() -> None:
    command = resolve_source(source="command", source_command="gh auth token", environ=ENVIRON)
    assert command.kind == "command"
    assert command.command == "gh auth token"
    assert command.value is None

    ref = resolve_source(
        source="ref",
        source_ref="op://Private/Anthropic/api-key",
        source_refresh="55m",
        environ=ENVIRON,
    )
    assert ref.kind == "ref"
    assert ref.ref == "op://Private/Anthropic/api-key"
    assert ref.refresh == "55m"
    assert ref.value is None


@pytest.mark.parametrize(
    ("source", "kwargs", "field"),
    [
        ("value", {"value": None}, "value"),
        ("value", {"value": ""}, "value"),
        ("env", {"source_name": None}, "sourceName"),
        ("env", {"source_name": ""}, "sourceName"),
        ("command", {"source_command": None}, "sourceCommand"),
        ("command", {"source_command": "  "}, "sourceCommand"),
        ("ref", {"source_ref": None}, "sourceRef"),
        ("ref", {"source_ref": ""}, "sourceRef"),
        ("ref", {"source_ref": "op://x/y", "source_refresh": ""}, "sourceRefresh"),
    ],
)
def test_resolve_source_invalid_body_raises_with_field(
    source: str, kwargs: dict[str, Any], field: str
) -> None:
    payload: dict[str, Any] = {"value": None}
    payload.update(kwargs)
    with pytest.raises(CodeError) as caught:
        resolve_source(source=source, environ=ENVIRON, **payload)
    assert caught.value.body.code == "secret.source_invalid"
    assert caught.value.body.params == {"source": source, "field": field}


def test_env_candidates_lists_known_names_without_values() -> None:
    found = env_candidates(environ=ENVIRON)
    assert [(item.env, item.service) for item in found] == [
        ("GITHUB_TOKEN", "github"),
        ("OPENAI_API_KEY", "openai"),
    ]
    assert all(item.providers == () for item in found)
    assert all(item.stored is None for item in found)
    # Значений переменных в результате нет.
    assert "sk-test-openai" not in str(found)


def test_env_candidates_maps_providers_and_stored() -> None:
    found = env_candidates(
        environ=ENVIRON,
        provider_envs={"OPENAI_API_KEY": ["openai-main", "openai-second"]},
        stored_services={"openai"},
    )
    by_env = {item.env: item for item in found}
    assert by_env["OPENAI_API_KEY"].providers == ("openai-main", "openai-second")
    assert by_env["OPENAI_API_KEY"].stored is True
    assert by_env["GITHUB_TOKEN"].providers == ()
    assert by_env["GITHUB_TOKEN"].stored is False


def test_parse_import_file_skips_comments_and_empty_lines() -> None:
    content = (
        "# комментарий\r\n"
        "\r\n"
        "api.example.com,*.other.io API_KEY=secret with = signs\r\n"
        "   \n"
        "single.host ONE=1\n"
    )
    entries = parse_import_file(content)
    assert [(entry.line, entry.hosts, entry.env, entry.value) for entry in entries] == [
        (3, ("api.example.com", "*.other.io"), "API_KEY", "secret with = signs"),
        (5, ("single.host",), "ONE", "1"),
    ]
    assert [entry.index for entry in entries] == [0, 1]
    assert all(entry.status == "new" for entry in entries)


def test_parse_import_file_marks_broken_lines_invalid() -> None:
    entries = parse_import_file("no-pair-line\nbad host name KEY=value\n=NOENV=x\nHOST=  \n")
    assert [entry.status for entry in entries] == ["invalid", "invalid", "invalid", "invalid"]
    assert {entry.problem for entry in entries} == {
        "secret.import_invalid",
        "secret.invalid_spec",
    }


def test_parse_import_file_rejects_bad_host_and_env_names() -> None:
    entries = parse_import_file("bad host KEY=v\nHOST 2BAD=v\n")
    # Первый пробел делит строку на хосты и пару: хосты с пробелом не собираются.
    assert entries[0].hosts == ("bad",)
    assert entries[0].status == "invalid"
    assert entries[1].env == "2BAD"
    assert entries[1].status == "invalid"


def _custom(env: str, targets: list[str], scope: str = "global") -> CustomSecretInfo:
    return CustomSecretInfo(
        scope=scope, targets=targets, env=env, placeholder="ph", value="(stored)"
    )


def test_apply_import_statuses_new_update_conflict() -> None:
    entries = parse_import_file(
        "api.example.com,*.extra.io API_KEY=v1\n"
        "other.io API_KEY=v2\n"
        "third.io OTHER=v3\n"
        "api.example.com SANDBOX_ONLY=v4\n"
    )
    listing = SecretsList(
        custom_secrets=[
            _custom("API_KEY", ["*.extra.io", "api.example.com"]),
            _custom("OTHER", ["third.io"]),
            _custom("SANDBOX_ONLY", ["api.example.com"], scope="demo"),
        ]
    )
    statuses = apply_import_statuses(entries, listing.custom_secrets)
    assert [entry.status for entry in statuses] == [
        "update",  # те же хосты (порядок не важен) и переменная
        "conflict",  # переменная занята другими хостами
        "update",
        "new",  # запись в другой области не считается
    ]


def test_preview_import_counts_total_and_accepted() -> None:
    content = "# только комментарий\napi.example.com API_KEY=v\nbroken line\n"
    listing = SecretsList(custom_secrets=[])
    preview = preview_import_file(content, listing)
    assert preview.total == 2
    assert preview.accepted == 1
    assert preview.entries[0].status == "new"
    assert preview.entries[1].status == "invalid"


def test_check_import_size_limit_is_64_kib() -> None:
    check_import_size("a" * (64 * 1024))
    with pytest.raises(CodeError) as caught:
        check_import_size("a" * (64 * 1024 + 1))
    assert caught.value.body.code == "secret.import_too_large"


def test_require_import_entries_rejects_file_without_records() -> None:
    with pytest.raises(CodeError) as caught:
        require_import_entries("# только комментарии\n\n")
    assert caught.value.body.code == "secret.import_invalid"


def test_import_entry_defaults_are_immutable() -> None:
    entry = ImportEntry(index=0, line=1, hosts=("a.example.com",), env="K", value="v")
    assert entry.status == "new"
    assert entry.problem is None
