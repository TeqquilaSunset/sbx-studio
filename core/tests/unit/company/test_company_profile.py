"""Профиль компании: образец, модель, схема, разбор и ошибки (5.12, T-3.14.15)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, get_args

import pytest

from sbx_studio.company.models import (
    CompanyProfile,
    PolicyMode,
    proxy_bypass_entry_problem,
)
from sbx_studio.company.profile import PROFILE_INVALID_CODE, parse_company_profile
from sbx_studio.diagnostics import policy_mode as diagnostics_policy_mode
from sbx_studio.network import policy_mode as network_policy_mode
from sbx_studio.shared.problems import CodeError

REPO_ROOT = Path(__file__).resolve().parents[4]
SAMPLE = REPO_ROOT / "fixtures" / "company-profile" / "company-profile.yaml"


def _sample_text() -> str:
    return SAMPLE.read_text(encoding="utf-8")


def _minimal(extra: str = "") -> str:
    return f"schema: 1\ntitle: Тест\nversion: '1.0'\n{extra}"


def _invalid(text: str) -> CodeError:
    with pytest.raises(CodeError) as caught:
        parse_company_profile(text)
    error = caught.value
    assert error.body.code == PROFILE_INVALID_CODE
    assert error.body.technical
    return error


def test_sample_profile_parses_with_all_blocks() -> None:
    profile = parse_company_profile(_sample_text())

    assert profile.schema == 1
    assert profile.title == "Профиль компании «Пример»"
    assert profile.version == "2027.01"
    assert profile.updated_at == "2027-01-01T10:00:00Z"
    assert profile.sbx.proxy == "http://proxy.corp.example:8080"
    assert profile.sbx.no_proxy == [
        "nexus.corp.example",
        "*.corp.example",
        ".internal.example",
        "10.0.0.0/8",
        "172.16.0.0/12",
    ]
    assert profile.sbx.telemetry is False
    assert profile.sbx.policy_mode == "deny-all"
    assert profile.app.proxy_bypass == [
        "nexus.corp.example",
        "*.corp.example",
        ".internal.example",
        "10.0.0.0/8",
        "192.168.0.0/16",
    ]
    assert profile.app.default_resources is not None
    assert profile.app.default_resources.cpus == 2
    assert profile.app.default_resources.memory == "4g"
    assert len(profile.stores) == 1
    store = profile.stores[0]
    assert store.title == "Корпоративный Nexus"
    assert store.kind == "oci"
    assert store.endpoint == "nexus.corp.example:8443"
    assert store.namespace == "releases"
    assert store.path_prefix == "/repository/sbx-studio"
    assert store.ca == "demo-ca"
    assert store.auth.method == "credentials"
    assert store.auth.username == "employee"
    assert len(profile.certificates) == 1
    assert profile.certificates[0].name == "demo-ca"
    assert profile.certificates[0].pem.startswith("-----BEGIN CERTIFICATE-----")
    assert [provider.id for provider in profile.providers] == ["demo-cloud", "demo-local"]
    cloud = profile.providers[0]
    assert cloud.endpoint == "https://api.demo-cloud.test/v1"
    assert cloud.auth.secret is not None
    assert cloud.auth.secret.env == "DEMO_CLOUD_API_KEY"
    assert cloud.auth.secret.host is None
    assert cloud.default_model == "demo-fast"
    assert cloud.local is False
    local = profile.providers[1]
    assert local.local is True
    assert local.auth.secret is None


def test_minimal_profile_defaults_to_empty_blocks() -> None:
    profile = parse_company_profile(_minimal())
    assert profile.schema == 1
    assert profile.updated_at is None
    assert profile.sbx.proxy is None
    assert profile.sbx.no_proxy == []
    assert profile.sbx.telemetry is None
    assert profile.sbx.policy_mode is None
    assert profile.app.proxy_bypass == []
    assert profile.app.default_resources is None
    assert profile.stores == []
    assert profile.certificates == []
    assert profile.providers == []


def test_comments_and_unquoted_dates_are_tolerated() -> None:
    text = (
        "# комментарий администратора\n"
        "schema: 1\n"
        "title: Тест\n"
        "version: 2027.01\n"  # YAML прочитает числом — версия остаётся строкой
        "updatedAt: 2027-01-01T10:00:00Z\n"  # YAML прочитает датой — строка ISO
        "sbx:\n"
        "  telemetry: true  # включена\n"
    )
    profile = parse_company_profile(text)
    assert profile.version == "2027.01"
    # Дата без кавычек приходит из YAML объектом — модель приводит её к ISO-строке.
    assert profile.updated_at == "2027-01-01T10:00:00+00:00"
    assert profile.sbx.telemetry is True


def test_updated_at_accepts_date_only() -> None:
    profile = parse_company_profile(_minimal("updatedAt: '2027-01-01'\n"))
    assert profile.updated_at == "2027-01-01"


def test_updated_at_rejects_non_iso_string() -> None:
    error = _invalid(_minimal("updatedAt: вчера\n"))
    assert error.body.details[0].code == "schema.field_invalid"
    assert error.body.details[0].key == "updatedAt"


def test_yaml_syntax_error_is_reported() -> None:
    error = _invalid("schema: 1\ntitle: [\n")
    detail = error.body.details[0]
    assert detail.code == "yaml.syntax"
    assert detail.line is not None and detail.line >= 1
    assert "YAML" in error.body.technical


def test_non_mapping_document_is_reported() -> None:
    error = _invalid("- schema\n- title\n")
    assert error.body.details[0].code == "schema.invalid"
    assert "mapping" in error.body.technical


def test_multiple_documents_are_rejected() -> None:
    error = _invalid("schema: 1\ntitle: A\nversion: '1'\n---\nschema: 1\n")
    assert error.body.details[0].code == "schema.invalid"


def test_missing_title_is_reported_as_required_field() -> None:
    error = _invalid("schema: 1\nversion: '1'\n")
    assert [(detail.key, detail.code) for detail in error.body.details] == [
        ("title", "schema.field_required")
    ]


def test_missing_version_is_reported_as_required_field() -> None:
    error = _invalid("schema: 1\ntitle: Тест\n")
    assert [(detail.key, detail.code) for detail in error.body.details] == [
        ("version", "schema.field_required")
    ]


def test_empty_title_and_empty_version_are_rejected() -> None:
    error = _invalid("schema: 1\ntitle: ''\nversion: ''\n")
    keys = {detail.key for detail in error.body.details}
    assert keys == {"title", "version"}
    assert all(detail.code == "schema.field_invalid" for detail in error.body.details)


def test_unsupported_schema_is_rejected() -> None:
    error = _invalid("schema: 2\ntitle: Тест\nversion: '1'\n")
    assert error.body.details[0].key == "schema"
    assert error.body.details[0].code == "schema.field_invalid"


def test_empty_default_resources_block_is_rejected() -> None:
    error = _invalid(_minimal("app:\n  defaultResources: {}\n"))
    assert error.body.details[0].key == "app.defaultResources"
    assert error.body.details[0].code == "schema.field_invalid"
    assert "cpus or memory" in error.body.technical


def test_invalid_policy_mode_is_rejected() -> None:
    error = _invalid(_minimal("sbx:\n  policyMode: unrestricted\n"))
    assert error.body.details[0].key == "sbx.policyMode"
    assert error.body.details[0].code == "schema.field_invalid"
    assert "deny-all" in error.body.technical


@pytest.mark.parametrize("value", ["http://bad", "example.com:99999", "a.*.b.com", "X.COM", ""])
def test_invalid_proxy_bypass_entry_is_rejected(value: str) -> None:
    error = _invalid(_minimal(f"app:\n  proxyBypass:\n    - '{value}'\n"))
    assert error.body.details[0].key == "app.proxyBypass[0]"
    assert error.body.details[0].code == "schema.field_invalid"


@pytest.mark.parametrize(
    "entry",
    [
        "nexus.corp.example",
        "*.corp.example",
        "**.corp.example",
        ".corp.example",
        "10.0.0.0/8",
        "192.168.1.10",
        "::1",
        "nexus.corp.example:8443",
        "внутренний.пример.локальный",
    ],
)
def test_valid_proxy_bypass_entry_forms(entry: str) -> None:
    assert proxy_bypass_entry_problem(entry) is None
    profile = parse_company_profile(_minimal(f"app:\n  proxyBypass:\n    - '{entry}'\n"))
    assert profile.app.proxy_bypass == [entry]


def test_invalid_no_proxy_entry_is_rejected() -> None:
    error = _invalid(_minimal("sbx:\n  noProxy:\n    - 'https://bad.example'\n"))
    assert error.body.details[0].key == "sbx.noProxy[0]"
    assert error.body.details[0].code == "schema.field_invalid"


@pytest.mark.parametrize(
    "proxy",
    ["proxy.corp.example:8080", "socks5://proxy.corp.example:1080", "http://user:pass@proxy:8080"],
)
def test_invalid_proxy_url_is_rejected(proxy: str) -> None:
    error = _invalid(_minimal(f"sbx:\n  proxy: '{proxy}'\n"))
    assert error.body.details[0].key == "sbx.proxy"
    assert error.body.details[0].code == "schema.field_invalid"


def test_password_in_store_auth_is_rejected() -> None:
    error = _invalid(
        _minimal(
            "stores:\n"
            "  - title: Nexus\n"
            "    kind: oci\n"
            "    endpoint: nexus.corp.example:8443\n"
            "    namespace: releases\n"
            "    auth:\n"
            "      method: credentials\n"
            "      username: employee\n"
            "      password: secret\n"
        )
    )
    assert error.body.details[0].key == "stores[0].auth.password"
    assert error.body.details[0].code == "schema.unknown_field"


@pytest.mark.parametrize(
    "secret_block",
    ["value: sk-secret", "token: sk-secret", "password: sk-secret", "host: h\n        value: v"],
)
def test_key_values_in_provider_auth_are_rejected(secret_block: str) -> None:
    error = _invalid(
        _minimal(
            "providers:\n"
            "  - id: cloud\n"
            "    schema: 1\n"
            "    title: Облако\n"
            "    endpoint: https://api.example.test/v1\n"
            "    auth:\n"
            "      secret:\n"
            f"        {secret_block}\n"
        )
    )
    assert error.body.details[0].code == "schema.unknown_field"
    assert ".auth.secret." in (error.body.details[0].key or "")


def test_private_key_in_certificate_is_rejected() -> None:
    error = _invalid(
        _minimal(
            "certificates:\n"
            "  - name: corp-ca\n"
            "    pem: |\n"
            "      -----BEGIN PRIVATE KEY-----\n"
            "      MIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n"
            "      -----END PRIVATE KEY-----\n"
        )
    )
    assert error.body.details[0].key == "certificates[0].pem"
    assert error.body.details[0].code == "schema.field_invalid"
    assert "private key" in error.body.technical


def test_invalid_certificate_name_is_rejected() -> None:
    error = _invalid(
        _minimal(
            "certificates:\n"
            "  - name: 'Bad_Name!'\n"
            "    pem: |\n"
            "      -----BEGIN CERTIFICATE-----\n"
            "      MIIB\n"
            "      -----END CERTIFICATE-----\n"
        )
    )
    assert error.body.details[0].key == "certificates[0].name"
    assert error.body.details[0].code == "schema.field_invalid"


def test_unknown_top_level_field_is_rejected() -> None:
    error = _invalid(_minimal("passwords:\n  - secret\n"))
    assert error.body.details[0].key == "passwords"
    assert error.body.details[0].code == "schema.unknown_field"


@pytest.mark.parametrize(
    ("kind_block", "key"),
    [
        # Файловому хранилищу нужен блок file; реестру он запрещён (5.9, 5.12).
        ("kind: file\n    endpoint: https://files.example.test\n    namespace: n\n", "stores[0]"),
        (
            "kind: oci\n    endpoint: nexus.example.test:8443\n    namespace: n\n"
            "    file:\n      type: nexus-raw\n      repository: r\n",
            "stores[0]",
        ),
    ],
)
def test_store_file_block_must_match_kind(kind_block: str, key: str) -> None:
    error = _invalid(
        _minimal(
            f"stores:\n  - title: Хранилище\n    {kind_block}    auth:\n      method: anonymous\n"
        )
    )
    assert error.body.details[0].key == key
    assert error.body.details[0].code == "schema.field_invalid"


def test_policy_mode_literal_matches_core_constants() -> None:
    values = set(get_args(PolicyMode))
    assert values == set(diagnostics_policy_mode.POLICY_MODES)
    assert values == set(network_policy_mode.POLICY_MODES)


def test_company_profile_schema_matches_committed_file() -> None:
    path = REPO_ROOT / "schemas" / "company-profile.json"
    assert path.is_file()
    schema = CompanyProfile.model_json_schema(by_alias=True)
    expected = (json.dumps(schema, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    assert path.read_bytes() == expected


def test_company_profile_schema_is_strict_and_lists_fields() -> None:
    schema: dict[str, Any] = json.loads(
        (REPO_ROOT / "schemas" / "company-profile.json").read_text(encoding="utf-8")
    )
    assert schema["additionalProperties"] is False
    properties = schema["properties"]
    assert {
        "schema",
        "title",
        "version",
        "updatedAt",
        "sbx",
        "app",
        "stores",
        "certificates",
        "providers",
    } <= set(properties)
    assert "policyMode" in schema["$defs"]["CompanySbx"]["properties"]
    assert "proxyBypass" in schema["$defs"]["CompanyApp"]["properties"]
