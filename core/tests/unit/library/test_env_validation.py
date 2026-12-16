"""Проверка переменных образа (FR-ENV-02): ошибки имён и дубликатов, предупреждения."""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.library.service import LibraryService
from sbx_studio.library.validate import validate_library
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import SettingsStore


def make_image_library(tmp_path: Path, env_yaml: str) -> Path:
    root = tmp_path / "lib"
    (root / "images").mkdir(parents=True)
    (root / "library.yaml").write_text("schema: 1\ntitle: Test\n", encoding="utf-8")
    (root / "images" / "app.yaml").write_text(
        f"schema: 1\ntitle: App\nversion: '1.0.0'\nagent:\n  kind: shell\nenv:\n{env_yaml}",
        encoding="utf-8",
    )
    return root


def test_env_names_accept_letters_digits_and_underscore(tmp_path: Path) -> None:
    root = make_image_library(
        tmp_path,
        "  GOOD_NAME_1: ok\n  _LEADING: ok\n  lower_case: ok\n  a1_B2: ok\n",
    )
    result = validate_library(root)
    assert result.ok, [issue.model_dump() for issue in result.issues]
    assert [issue for issue in result.issues if issue.code == "env.invalid_name"] == []


def test_env_invalid_names_are_errors(tmp_path: Path) -> None:
    root = make_image_library(
        tmp_path,
        "  1STARTS_DIGIT: x\n  BAD-NAME: x\n  'BAD NAME': x\n  '': x\n",
    )
    result = validate_library(root)
    assert not result.ok
    invalid = [issue for issue in result.issues if issue.code == "env.invalid_name"]
    assert {issue.params["name"] for issue in invalid} == {
        "1STARTS_DIGIT",
        "BAD-NAME",
        "BAD NAME",
        "",
    }
    assert all(issue.key and issue.key.startswith("env.") for issue in invalid)


def test_env_duplicates_are_case_insensitive_errors(tmp_path: Path) -> None:
    root = make_image_library(
        tmp_path,
        "  API_KEY: one\n  api_key: two\n  Path: /x\n  PATH: /y\n",
    )
    result = validate_library(root)
    assert not result.ok
    duplicates = [issue for issue in result.issues if issue.code == "env.duplicate_name"]
    assert [(issue.params["key"], issue.params["first"]) for issue in duplicates] == [
        ("api_key", "API_KEY"),
        ("PATH", "Path"),
    ]
    assert duplicates[0].file == "images/app.yaml"
    assert duplicates[0].line is not None


def test_env_warnings_explain_consequences_and_keep_ok(tmp_path: Path) -> None:
    root = make_image_library(
        tmp_path,
        "  EMPTY: ''\n"
        "  PATH: /opt/bin\n"
        "  HTTP_PROXY: http://proxy:3128\n"
        "  https_proxy: http://proxy:3128\n"
        "  ALL_PROXY: socks5://proxy:1080\n"
        "  BASH_ENV: /etc/profile\n"
        "  NODE_EXTRA_CA_CERTS: /etc/ca.pem\n"
        "  JAVA_TOOL_OPTIONS: -DproxyPort=3128\n"
        "  PROXY_CA_CERT_B64: abc\n"
        "  SSL_CERT_FILE: /etc/ssl/cert.pem\n"
        "  REQUESTS_CA_BUNDLE: /etc/ssl/cert.pem\n",
    )
    result = validate_library(root)
    assert result.ok
    codes = [issue.code for issue in result.warnings]
    assert "env.empty_value" in codes
    assert codes.count("env.warning.proxy") == 3
    assert codes.count("env.warning.sbx_managed") == 6
    assert codes.count("env.warning.path") == 1
    assert all(issue.key and issue.key.startswith("env.") for issue in result.warnings)
    assert not any(issue.code.startswith("env.warning") for issue in result.issues)
    assert not any(issue.code == "env.empty_value" for issue in result.issues)


def test_env_errors_with_warnings_keep_result_not_ok(tmp_path: Path) -> None:
    root = make_image_library(
        tmp_path,
        "  PATH: /opt/bin\n  EMPTY: ''\n  BAD-NAME: x\n",
    )
    result = validate_library(root)
    assert not result.ok
    assert sorted(issue.code for issue in result.warnings) == [
        "env.empty_value",
        "env.warning.path",
    ]
    assert "env.invalid_name" in [issue.code for issue in result.issues]


def test_save_with_env_warnings_succeeds_and_returns_warnings(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    service.create_library(tmp_path / "lib")
    library = service.current()
    document = library.read_document("image", "opencode")
    data = document.document_json()
    data["env"] = {"PATH": "/opt/bin", "EMPTY": ""}
    saved = library.write_document("image", "opencode", data, document.hash)
    assert sorted(issue.code for issue in saved.warnings) == [
        "env.empty_value",
        "env.warning.path",
    ]
    assert saved.model is not None


def test_save_with_env_duplicate_fails_validation(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    service.create_library(tmp_path / "lib")
    library = service.current()
    document = library.read_document("image", "opencode")
    data = document.document_json()
    data["env"] = {"API_KEY": "1", "api_key": "2"}
    with pytest.raises(CodeError) as caught:
        library.write_document("image", "opencode", data, document.hash)
    assert caught.value.body.code == "library.validation_failed"
    assert any(issue.code == "env.duplicate_name" for issue in caught.value.body.details)
