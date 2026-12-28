"""Негативные тесты загрузчика каталогов: правила и коды ошибок."""

from __future__ import annotations

import copy
from typing import Any

import pytest

from sbx_studio.catalogs.loader import build_catalog
from sbx_studio.shared.problems import CodeError

SHA256 = "sha256:" + "a1" * 32
DIGEST256 = "b2" * 32


def shell_agents() -> dict[str, Any]:
    """Минимально допустимый каталог агентов — фон для проверок инструментов."""
    return {
        "agents": {
            "shell": {
                "id": "shell",
                "title": "Shell",
                "summary": "Empty agent",
                "versionKind": "none",
                "baseTemplate": {"image": "example/base", "digest": SHA256},
                "releases": [],
                "recipe": {},
            }
        }
    }


def valid_tool() -> dict[str, Any]:
    """Минимально допустимый инструмент с закреплённым выпуском (без обёртки)."""
    return {
        "demo": {
            "id": "demo",
            "title": "Demo",
            "summary": "Test tool",
            "versionKind": "fixed",
            "paramsSchema": {"type": "object", "properties": {}},
            "releases": [
                {
                    "version": "1.2.3",
                    "default": True,
                    "assets": [
                        {
                            "id": "demo",
                            "name": "demo-1.2.3-linux-x64.tar.gz",
                            "url": "https://example.com/demo-1.2.3-linux-x64.tar.gz",
                            "digest": {"algorithm": "sha256", "value": DIGEST256},
                            "arch": "x64",
                        },
                        {
                            "id": "demo",
                            "name": "demo-1.2.3-linux-arm64.tar.gz",
                            "url": "https://example.com/demo-1.2.3-linux-arm64.tar.gz",
                            "digest": {"algorithm": "sha256", "value": DIGEST256},
                            "arch": "arm64",
                        },
                    ],
                }
            ],
            "recipe": {
                "dockerfile": [
                    {"user": "root", "line": "COPY assets/{asset:demo} /tmp/demo.tgz"},
                    {"user": "root", "line": "RUN tar -xzf /tmp/demo.tgz -C /usr/local"},
                ],
                "env": {},
                "network": {"domains": ["example.com:443"], "ports": []},
                "checks": [
                    {"id": "demo-version", "command": "demo --version", "expect": "^v{version}$"}
                ],
            },
        }
    }


def build_with_tools(tools: dict[str, Any]) -> None:
    build_catalog(shell_agents(), {"tools": tools})


def find_issue(error: CodeError, code: str) -> Any:
    """Ищет замечание с данным кодом в теле ошибки."""
    issues = [issue for issue in error.body.details if issue.code == code]
    assert issues, f"no issue {code} in {[i.code for i in error.body.details]}"
    return issues[0]


def expect_issue(tools: dict[str, Any], code: str) -> Any:
    with pytest.raises(CodeError) as caught:
        build_with_tools(tools)
    return find_issue(caught.value, code)


def test_valid_tool_and_agent_pass() -> None:
    catalog = build_catalog(shell_agents(), {"tools": valid_tool()})
    assert "demo" in catalog.tools
    assert catalog.agents["shell"].id == "shell"
    # Сторонние записи могут быть только по-русски: английский текст не обязателен.
    assert catalog.agents["shell"].title_en is None
    assert catalog.tools["demo"].summary_en is None


def test_builtin_catalog_requires_english_text() -> None:
    """Флаг встроенного каталога требует английские название и описание."""
    with pytest.raises(CodeError) as caught:
        build_catalog(shell_agents(), {"tools": valid_tool()}, require_english=True)
    issues = {(issue.key, issue.code) for issue in caught.value.body.details}
    assert ("shell.titleEn", "catalog.translation.missing") in issues
    assert ("shell.summaryEn", "catalog.translation.missing") in issues
    # Агент исправлен — теперь замечания у инструмента.
    agents = shell_agents()
    agents["agents"]["shell"].update({"titleEn": "Shell", "summaryEn": "Empty agent"})
    with pytest.raises(CodeError) as caught_tool:
        build_catalog(agents, {"tools": valid_tool()}, require_english=True)
    tool_issues = {(issue.key, issue.code) for issue in caught_tool.value.body.details}
    assert ("demo.titleEn", "catalog.translation.missing") in tool_issues
    assert ("demo.summaryEn", "catalog.translation.missing") in tool_issues


def test_builtin_catalog_accepts_english_text() -> None:
    agents = shell_agents()
    agents["agents"]["shell"].update({"titleEn": "Shell", "summaryEn": "Empty agent"})
    tools = valid_tool()
    tools["demo"].update({"titleEn": "Demo", "summaryEn": "Test tool"})
    catalog = build_catalog(agents, {"tools": tools}, require_english=True)
    assert catalog.agents["shell"].title_en == "Shell"
    assert catalog.tools["demo"].summary_en == "Test tool"
    assert catalog.tools["demo"].title == "Demo"


def test_digest_malformed_is_rejected() -> None:
    tools = valid_tool()
    tools["demo"]["releases"][0]["assets"][0]["digest"]["value"] = "zz" * 16
    issue = expect_issue(tools, "catalog.digest.malformed")
    assert "assets[0]" in issue.key


def test_sha512_digest_length_is_checked() -> None:
    tools = valid_tool()
    tools["demo"]["releases"][0]["assets"][0]["digest"] = {
        "algorithm": "sha512",
        "value": DIGEST256,  # длина sha256, а не sha512
    }
    expect_issue(tools, "catalog.digest.malformed")


def test_http_url_is_rejected() -> None:
    tools = valid_tool()
    tools["demo"]["releases"][0]["assets"][0]["url"] = "http://example.com/demo.tgz"
    expect_issue(tools, "catalog.url.insecure")


def test_duplicate_asset_id_arch_is_rejected() -> None:
    tools = valid_tool()
    assets = tools["demo"]["releases"][0]["assets"]
    assets[1]["arch"] = "x64"
    expect_issue(tools, "catalog.assets.duplicate")


def test_missing_arch_coverage_is_rejected() -> None:
    tools = valid_tool()
    assets = tools["demo"]["releases"][0]["assets"]
    tools["demo"]["releases"][0]["assets"] = assets[:1]  # осталась только x64
    issue = expect_issue(tools, "catalog.assets.arch.missing")
    assert issue.params["missing"] == "arm64"


def test_unknown_template_param_is_rejected() -> None:
    tools = valid_tool()
    tools["demo"]["recipe"]["dockerfile"][1]["line"] += " && echo {mystery}"
    issue = expect_issue(tools, "catalog.template.param")
    assert issue.params["name"] == "mystery"


def test_shell_variables_are_not_placeholders() -> None:
    """${VAR} в строках Dockerfile — переменные оболочки, а не шаблоны."""
    tools = valid_tool()
    tools["demo"]["recipe"]["dockerfile"][1]["line"] = (
        "RUN tar -xzf /tmp/demo.tgz -C /usr/local && ENV_PATCH=${PATH}"
    )
    build_with_tools(tools)


def test_unknown_asset_reference_is_rejected() -> None:
    tools = valid_tool()
    tools["demo"]["recipe"]["dockerfile"][0]["line"] = "COPY assets/{asset:other} /tmp/demo.tgz"
    issue = expect_issue(tools, "catalog.template.asset.unknown")
    assert issue.params["name"] == "other"


def test_param_placeholder_known_from_defaults() -> None:
    tools = valid_tool()
    tools["demo"]["defaultParams"] = {"flavor": "full"}
    tools["demo"]["recipe"]["checks"][0]["expect"] = "^v{version}-{flavor}$"
    build_with_tools(tools)


def test_bad_expect_regex_is_rejected() -> None:
    tools = valid_tool()
    tools["demo"]["recipe"]["checks"][0]["expect"] = "^v(unclosed"
    expect_issue(tools, "catalog.check.expect")


def test_tool_without_checks_is_rejected() -> None:
    tools = valid_tool()
    tools["demo"]["recipe"]["checks"] = []
    expect_issue(tools, "catalog.checks.empty")


def test_bad_env_key_and_domain_are_rejected() -> None:
    tools = valid_tool()
    tools["demo"]["recipe"]["env"] = {"9BAD KEY": "1"}
    tools["demo"]["recipe"]["network"]["domains"] = ["https://example.com/path"]
    issue = expect_issue(tools, "catalog.env.key")
    assert issue.key == "demo.recipe.env.9BAD KEY"
    # Домен проверяется после ключей переменных — прогоним отдельно
    tools = valid_tool()
    tools["demo"]["recipe"]["network"]["domains"] = ["https://example.com/path"]
    expect_issue(tools, "catalog.domain.malformed")


def test_fixed_version_requires_single_default_release() -> None:
    tools = valid_tool()
    tools["demo"]["releases"] = tools["demo"]["releases"] * 2
    expect_issue(tools, "catalog.releases.single")


def test_release_table_requires_one_default() -> None:
    agents = shell_agents()
    release: dict[str, Any] = {
        "version": "1.0.0",
        "default": False,
        "assets": [
            {
                "id": "agent",
                "name": "agent-1.0.0.tar.gz",
                "url": "https://example.com/agent-1.0.0.tar.gz",
                "digest": {"algorithm": "sha256", "value": DIGEST256},
                "arch": arch,
            }
            for arch in ("x64", "arm64")
        ],
    }
    agents["agents"]["daemon"] = {
        "id": "daemon",
        "title": "Daemon",
        "summary": "Agent with two defaults",
        "versionKind": "release-table",
        "serverPort": 5000,
        "baseTemplate": {"image": "example/base", "digest": SHA256},
        "releases": [copy.deepcopy(release), copy.deepcopy(release)],
        "recipe": {},
    }
    with pytest.raises(CodeError) as caught:
        build_catalog(agents, {"tools": valid_tool()})
    find_issue(caught.value, "catalog.releases.default")


def test_metadata_kind_requires_version_source() -> None:
    tools = valid_tool()
    tools["demo"]["versionKind"] = "metadata"
    expect_issue(tools, "catalog.source.missing")


def test_params_schema_must_be_object_schema() -> None:
    tools = valid_tool()
    tools["demo"]["paramsSchema"] = {"type": "string"}
    expect_issue(tools, "catalog.schema.object")


def test_default_params_must_match_schema() -> None:
    tools = valid_tool()
    tools["demo"]["paramsSchema"] = {
        "type": "object",
        "properties": {"flavor": {"enum": ["full", "slim"]}},
        "additionalProperties": False,
    }
    tools["demo"]["defaultParams"] = {"flavor": "mega"}
    expect_issue(tools, "catalog.defaults.invalid")


def test_record_id_mismatch_is_rejected() -> None:
    tools = valid_tool()
    tools["demo"]["id"] = "other"
    expect_issue(tools, "catalog.id.mismatch")


def test_bad_root_shape_is_rejected() -> None:
    with pytest.raises(CodeError) as caught:
        build_catalog({"agents": {}}, {"no-tools-here": {}})
    assert caught.value.body.code == "catalog.invalid"


def test_unknown_version_kind_fails_schema() -> None:
    """Неизвестный вид версии отсекается моделью Pydantic, а не правилами."""
    tools = valid_tool()
    tools["demo"]["versionKind"] = "sometimes"
    with pytest.raises(CodeError) as caught:
        build_with_tools(tools)
    assert caught.value.body.details == []  # ошибка схемы — без построчных замечаний
    assert "schema" in caught.value.body.technical


def test_agent_with_server_and_no_versions_is_rejected() -> None:
    agents = shell_agents()
    agents["agents"]["shell"]["serverPort"] = 4096
    with pytest.raises(CodeError) as caught:
        build_catalog(agents, {"tools": valid_tool()})
    find_issue(caught.value, "catalog.port.unexpected")


def test_base_template_digest_must_be_sha256() -> None:
    agents = shell_agents()
    agents["agents"]["shell"]["baseTemplate"]["digest"] = "sha512:" + "a1" * 64
    with pytest.raises(CodeError) as caught:
        build_catalog(agents, {"tools": valid_tool()})
    find_issue(caught.value, "catalog.template.digest")


def test_invalid_schema_does_not_break_defaults_check() -> None:
    """Негодная схема даёт своё замечание, а не сырую ошибку jsonschema."""
    tools = valid_tool()
    tools["demo"]["paramsSchema"] = {"type": 123}
    with pytest.raises(CodeError) as caught:
        build_with_tools(tools)
    find_issue(caught.value, "catalog.schema.invalid")


def test_placeholders_are_checked_outside_dockerfile() -> None:
    """Подстановки проверяются в командах и ожиданиях проверок и в инструкциях."""
    tools = valid_tool()
    tools["demo"]["recipe"]["checks"][0]["expect"] = "^{mistake}$"
    tools["demo"]["recipe"]["instructions"] = "Use {oops} carefully"
    with pytest.raises(CodeError) as caught:
        build_with_tools(tools)
    find_issue(caught.value, "catalog.template.param")
    assert "mistake" in caught.value.body.technical
    assert "oops" in caught.value.body.technical


def test_placeholders_are_checked_in_version_source() -> None:
    tools = valid_tool()
    tools["demo"]["versionKind"] = "metadata"
    tools["demo"]["versionSource"] = {
        "url": "https://example.com/{typo}/releases.json",
        "assetId": "demo",
        "assetName": "demo-{version}.tar.gz",
    }
    with pytest.raises(CodeError) as caught:
        build_with_tools(tools)
    find_issue(caught.value, "catalog.template.param")
    assert "typo" in caught.value.body.technical


def test_issues_carry_codes_and_notes_go_to_technical() -> None:
    """Интерфейсу — коды и параметры; пояснение разработчику — в техническом тексте."""
    tools = valid_tool()
    tools["demo"]["releases"] = []
    with pytest.raises(CodeError) as caught:
        build_with_tools(tools)
    issue = find_issue(caught.value, "catalog.releases.single")
    assert issue.hint is None
    assert "fixed version needs one release" in caught.value.body.technical
