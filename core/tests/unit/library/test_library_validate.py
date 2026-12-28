"""Юнит-тесты validate.py: правила хостов, схема со строками, ссылки, итог проверки (FR-NET-02)."""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.library.validate import (
    WARNING_CODES,
    ValidationResult,
    check_host_entry,
    host_is_covered,
    validate_document,
    validate_library,
)
from sbx_studio.library.yaml_io import load_bytes
from sbx_studio.shared.problems import Issue


def issues_of(root: Path) -> list[Issue]:
    return validate_library(root).issues


def codes(issues: list[Issue]) -> list[str]:
    return [issue.code for issue in issues]


def make_library(tmp_path: Path, files: dict[str, str]) -> Path:
    for relative, text in files.items():
        path = tmp_path / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode("utf-8"))
    (tmp_path / "certs").mkdir(exist_ok=True)
    return tmp_path


@pytest.mark.parametrize(
    ("entry", "expected"),
    [
        ("example.com", None),
        ("*.example.com", None),
        ("**.example.com", None),
        ("192.168.1.1", None),
        ("10.0.0.0/8", None),
        ("::1", None),
        ("[::1]:8080", None),
        ("api.nuget.org:443", None),
        ("localhost", None),
        ("внутренний.пример.локальный:8443", None),
        ("https://example.com", "host.scheme"),
        ("example.com/path", "host.path"),
        ("example.com:99999", "host.port_invalid"),
        ("example.com:", "host.port_invalid"),
        ("X.COM", "host.uppercase"),
        ("a.*.b.com", "host.wildcard_position"),
        ("*x.example.com", "host.wildcard_position"),
        ("-bad.com", "host.domain_invalid"),
        ("bad_host!.com", "host.domain_invalid"),
        ("  example.com  ", "host.spaces"),
        ("", "host.empty"),
    ],
)
def test_host_entry_rules(entry: str, expected: str | None) -> None:
    rule = check_host_entry(entry)
    code = rule[0] if rule else None
    assert code == expected, f"{entry!r}: {code} != {expected}"


def test_host_coverage() -> None:
    assert host_is_covered("api.example.com", ["*.example.com"])
    assert host_is_covered("a.b.example.com", ["**.example.com"])
    assert host_is_covered("10.1.2.3", ["10.0.0.0/8"])
    assert not host_is_covered("*.example.com", ["*.example.com"])
    assert not host_is_covered("other.org", ["*.example.com"])


def test_valid_library_is_ok(tmp_path: Path) -> None:
    root = make_library(
        tmp_path,
        {
            "library.yaml": "# манифест\nschema: 1\ntitle: Тест\n",
            "groups/main.yaml": (
                "# группа\nschema: 1\ntitle: Main\nhosts:\n"
                "  - alpha.example.com:443\n  - '*.example.com'\n"
            ),
            "images/app.yaml": (
                "schema: 1\ntitle: App\nversion: '1.0.0'\nagent:\n  kind: opencode\n"
                "network:\n  groups:\n    - main\nserver:\n  autostart: true\n  port: 4096\n"
            ),
        },
    )
    result = validate_library(root)
    assert result.ok, "\n".join(str(issue) for issue in result.issues)


def test_only_warnings_keep_result_ok(tmp_path: Path) -> None:
    root = make_library(
        tmp_path,
        {
            "library.yaml": "schema: 1\ntitle: Тест\n",
            "groups/main.yaml": (
                "schema: 1\ntitle: Main\nhosts:\n"
                "  - covered.example.com\n  - '*.example.com'\n  - covered.example.com\n"
            ),
        },
    )
    result = validate_library(root)
    assert set(codes(result.issues)) <= WARNING_CODES
    assert result.ok
    # Второй covered.example.com даёт и дубликат, и покрытие; оба элемента помечены.
    assert codes(result.issues) == ["host.covered", "host.duplicate", "host.covered"]


def test_syntax_error_names_file_line_column(tmp_path: Path) -> None:
    root = make_library(tmp_path, {"library.yaml": "schema: 1\n  bad: [\n"})
    issues = issues_of(root)
    assert codes(issues) == ["yaml.syntax"]
    assert issues[0].file == "library.yaml"
    assert issues[0].line == 2
    assert issues[0].column is not None and issues[0].column >= 3


def test_schema_error_names_key_and_line(tmp_path: Path) -> None:
    root = make_library(
        tmp_path,
        {
            "library.yaml": "schema: 1\ntitle: Тест\n",
            "images/app.yaml": ("schema: 1\ntitle: App\nversion: '1.0.0'\nagent:\n  kind: nope\n"),
        },
    )
    issues = [issue for issue in issues_of(root) if issue.file == "images/app.yaml"]
    agent_issues = [issue for issue in issues if issue.key == "agent.kind"]
    assert agent_issues, codes(issues)
    assert agent_issues[0].line == 5
    assert agent_issues[0].code == "schema.field_invalid"


def test_unknown_field_is_reported_with_line(tmp_path: Path) -> None:
    root = make_library(
        tmp_path,
        {
            "library.yaml": "schema: 1\ntitle: Тест\n",
            "groups/main.yaml": (
                "schema: 1\ntitle: Main\nhosts:\n  - a.example.com\nunknownKey: 1\n"
            ),
        },
    )
    issues = [issue for issue in issues_of(root) if issue.file == "groups/main.yaml"]
    assert "schema.unknown_field" in codes(issues)
    unknown = next(issue for issue in issues if issue.code == "schema.unknown_field")
    assert unknown.key == "unknownKey"
    assert unknown.line == 5


def test_missing_required_field_points_at_parent(tmp_path: Path) -> None:
    root = make_library(
        tmp_path,
        {
            "library.yaml": "schema: 1\ntitle: Тест\n",
            "images/app.yaml": (
                "schema: 1\ntitle: App\nversion: '1.0.0'\nagent:\n  release: '2.5.0'\n"
            ),
        },
    )
    issues = issues_of(root)
    missing = [issue for issue in issues if issue.code == "schema.field_required"]
    assert missing, codes(issues)
    # Ключа kind нет — ошибка стоит на отображении agent (строка его первого ключа).
    assert missing[0].key == "agent.kind"
    assert missing[0].line == 5


def test_references_must_exist(tmp_path: Path) -> None:
    root = make_library(
        tmp_path,
        {
            "library.yaml": "schema: 1\ntitle: Тест\n",
            "images/app.yaml": (
                "schema: 1\ntitle: App\nversion: '1.0.0'\nagent:\n  kind: opencode\n"
                "network:\n  groups:\n    - ghost\nprovider: ghost-provider\n"
                "certificates:\n  - ghost-ca\ntools:\n  - ghost-tool\n"
            ),
            "providers/corp.yaml": (
                "schema: 1\ntitle: Corp\nendpoint: https://ai.local\n"
                "network:\n  groups:\n    - ghost\n"
                "certificates:\n  - ghost-ca\n"
            ),
            "stores/main.yaml": (
                "schema: 1\ntitle: Main\nkind: oci\nendpoint: reg.local:5000\n"
                "namespace: lib\nauth:\n  method: anonymous\nca: ghost-ca\n"
            ),
        },
    )
    issues = issues_of(root)
    assert codes(issues).count("group.not_found") == 2
    assert "provider.not_found" in codes(issues)
    assert codes(issues).count("certificate.not_found") == 3
    assert "tool.not_found" in codes(issues)
    assert not result_ok(issues)


def result_ok(issues: list[Issue]) -> bool:
    return all(issue.code in WARNING_CODES for issue in issues)


def test_provider_default_model_and_store_rules(tmp_path: Path) -> None:
    root = make_library(
        tmp_path,
        {
            "library.yaml": "schema: 1\ntitle: Тест\n",
            "providers/corp.yaml": (
                "schema: 1\ntitle: Corp\nendpoint: https://ai.local\n"
                "defaultModel: nope\nmodels:\n  - id: m1\n  - id: m1\n"
            ),
            "stores/main.yaml": (
                "schema: 1\ntitle: Main\nkind: oci\nendpoint: https://bad/url\n"
                "namespace: lib\nauth:\n  method: anonymous\n  username: user\n"
            ),
        },
    )
    issues = issues_of(root)
    assert "provider.default_model_unknown" in codes(issues)
    assert "model.duplicate" not in codes(issues)  # дубликат модели здесь не проверяем (схема)
    assert "store.endpoint_invalid" in codes(issues)
    assert "store.unused_username" in codes(issues)


def test_image_name_and_probe_and_env_rules(tmp_path: Path) -> None:
    root = make_library(
        tmp_path,
        {
            "library.yaml": "schema: 1\ntitle: Тест\n",
            "groups/main.yaml": "schema: 1\ntitle: Main\nhosts:\n  - a.example.com\nprobe: ftp://x\n",
            "images/bad_name!.yaml": (
                "schema: 1\ntitle: App\nversion: '1.0.0'\nagent:\n  kind: shell\n"
                "env:\n  'bad name': x\n"
            ),
        },
    )
    issues = issues_of(root)
    assert "image.name_invalid" in codes(issues)
    assert "probe.invalid" in codes(issues)
    assert "env.invalid_name" in codes(issues)


def test_mixed_newlines_reported(tmp_path: Path) -> None:
    root = make_library(
        tmp_path,
        {
            "library.yaml": "schema: 1\ntitle: Тест\n",
            "groups/main.yaml": "schema: 1\r\ntitle: Main\nhosts:\n  - a.example.com\n",
        },
    )
    issues = issues_of(root)
    assert "yaml.mixed_newlines" in codes(issues)


def test_store_endpoint_port_must_be_in_range(tmp_path: Path) -> None:
    root = make_library(
        tmp_path,
        {
            "library.yaml": "schema: 1\ntitle: Тест\n",
            "stores/bad.yaml": (
                "schema: 1\ntitle: Bad\nkind: oci\nendpoint: registry.local:99999\n"
                "namespace: lib\nauth:\n  method: anonymous\n"
            ),
            "stores/good.yaml": (
                "schema: 1\ntitle: Good\nkind: oci\nendpoint: registry.local:65535\n"
                "namespace: lib\nauth:\n  method: anonymous\n"
            ),
            "stores/zero.yaml": (
                "schema: 1\ntitle: Zero\nkind: oci\nendpoint: registry.local:0\n"
                "namespace: lib\nauth:\n  method: anonymous\n"
            ),
        },
    )
    files_with_errors = {issue.file for issue in issues_of(root)}
    assert "stores/bad.yaml" in files_with_errors
    assert "stores/zero.yaml" in files_with_errors
    assert "stores/good.yaml" not in files_with_errors


def test_not_text_file_is_reported_with_file(tmp_path: Path) -> None:
    root = make_library(
        tmp_path,
        {
            "library.yaml": "schema: 1\ntitle: Тест\n",
            "groups/main.yaml": "schema: 1\ntitle: Main\nhosts:\n  - a.example.com\n",
        },
    )
    # Файл в cp1251: не UTF-8, но и не синтаксическая ошибка YAML.
    (root / "images").mkdir()
    (root / "images" / "cp1251.yaml").write_bytes(
        "schema: 1\ntitle: Образ\nversion: 1.0.0\nagent:\n  kind: shell\n".encode("cp1251")
    )
    issues = issues_of(root)
    assert any(
        issue.code == "file.not_text" and issue.file == "images/cp1251.yaml" for issue in issues
    )
    assert not result_ok(issues)


def test_validate_document_single(tmp_path: Path) -> None:
    node, _ = load_bytes(b"schema: 1\ntitle: Main\nhosts:\n  - https://bad\n")
    issues = validate_document("group", "main", node)
    assert codes(issues) == ["host.scheme"]


def test_validation_result_repr() -> None:
    result = ValidationResult([])
    assert result.ok
    assert "ok=True" in repr(result)


def test_issues_sorted_by_file_and_line(tmp_path: Path) -> None:
    root = make_library(
        tmp_path,
        {
            "library.yaml": "schema: 1\ntitle: Тест\n",
            "groups/z.yaml": "schema: 1\ntitle: Z\nhosts:\n  - 1\n".replace("1", "bad host!", 1),
            "images/a.yaml": (
                "schema: 1\ntitle: A\nversion: '1.0.0'\nagent:\n  kind: opencode\n"
                "network:\n  groups:\n    - ghost\n"
            ),
        },
    )
    issues = issues_of(root)
    files = [issue.file for issue in issues]
    assert files == sorted(files, key=lambda f: f or "") or files == [
        "groups/z.yaml",
        "images/a.yaml",
    ]
