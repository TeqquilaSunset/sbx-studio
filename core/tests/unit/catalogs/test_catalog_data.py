"""Тесты встроенных данных каталога: загрузка, схема формы, детерминированность (FR-AGT-05)."""

from __future__ import annotations

from importlib.resources import files as package_files
from pathlib import Path

import jsonschema  # type: ignore[import-untyped]
import pytest

from sbx_studio.catalogs.loader import load_catalogs
from sbx_studio.catalogs.models import Catalog, ToolRecord, VersionKind
from sbx_studio.shared.problems import CodeError

# Официальные источники ассетов: только эти хосты допускаются в каталоге.
OFFICIAL_URL_PREFIXES = (
    "https://github.com/anomalyco/opencode/releases/download/",
    "https://github.com/astral-sh/python-build-standalone/releases/download/",
    "https://nodejs.org/dist/",
    "https://builds.dotnet.microsoft.com/dotnet/",
)


@pytest.fixture
def catalog() -> Catalog:
    return load_catalogs()


def test_builtin_catalog_loads_and_has_all_records(catalog: Catalog) -> None:
    """Встроенный каталог загружается и содержит всех агентов и инструменты (5.2.8)."""
    assert set(catalog.agents) == {"opencode", "shell"}
    assert set(catalog.tools) == {"dotnet", "python", "node"}
    for agent in catalog.agents.values():
        assert agent.title and agent.summary
    for tool in catalog.tools.values():
        assert tool.title and tool.summary


def test_builtin_catalog_has_english_texts(catalog: Catalog) -> None:
    """Встроенные записи несут и русский, и английский текст (NFR-L10N-01)."""
    for agent in catalog.agents.values():
        assert agent.title_en and agent.title_en.strip()
        assert agent.summary_en and agent.summary_en.strip()
    for tool in catalog.tools.values():
        assert tool.title_en and tool.title_en.strip()
        assert tool.summary_en and tool.summary_en.strip()
    properties = catalog.tools["dotnet"].params_schema.get("properties")
    assert isinstance(properties, dict)
    sdk = properties.get("sdk")
    assert isinstance(sdk, dict) and sdk.get("descriptionEn")


def test_builtin_catalog_rejects_record_without_english_text(tmp_path: Path) -> None:
    """Для встроенного каталога отсутствие английского текста — ошибка загрузчика."""
    data_dir = package_files("sbx_studio.catalogs") / "data"
    agents_yaml = (data_dir / "agents.yaml").read_bytes().replace(b"    titleEn: Shell\n", b"")
    (tmp_path / "agents.yaml").write_bytes(agents_yaml)
    (tmp_path / "tools.yaml").write_bytes((data_dir / "tools.yaml").read_bytes())
    with pytest.raises(CodeError) as caught:
        load_catalogs(tmp_path)
    assert caught.value.body.code == "catalog.invalid"
    codes = {(issue.key, issue.code) for issue in caught.value.body.details}
    assert ("shell.titleEn", "catalog.translation.missing") in codes


def test_agent_opencode_release_table(catalog: Catalog) -> None:
    """Таблица выпусков opencode: закреплённый выпуск и хеши официальных ассетов."""
    opencode = catalog.agents["opencode"]
    assert opencode.version_kind is VersionKind.RELEASE_TABLE
    assert opencode.server_port == 4096
    assert opencode.base_template.image == "docker/sandbox-templates:opencode"
    assert opencode.base_template.from_line().startswith("FROM docker/sandbox-templates:opencode@")
    defaults = [release for release in opencode.releases if release.default]
    assert len(defaults) == 1
    assert [release.version for release in opencode.releases] == ["2.5.1", "2.5.0"]
    for release in opencode.releases:
        for asset in release.assets:
            assert len(asset.digest.value) == 64  # sha256 в hex
            assert asset.digest.algorithm.value == "sha256"
            assert asset.url.startswith(OFFICIAL_URL_PREFIXES)


def test_agent_shell_is_empty(catalog: Catalog) -> None:
    """Агент shell — пустой: нет ни версий, ни сервера, ни шагов установки."""
    shell = catalog.agents["shell"]
    assert shell.version_kind is VersionKind.NONE
    assert shell.server_port is None
    assert shell.releases == []
    assert shell.recipe.dockerfile == []
    assert shell.recipe.checks == []


def test_tool_form_schema_is_valid_json_schema(catalog: Catalog) -> None:
    """Схема параметров каждого инструмента — корректная JSON Schema (форма редактора)."""
    for tool in catalog.tools.values():
        jsonschema.Draft202012Validator.check_schema(tool.params_schema)
        assert tool.params_schema.get("type") == "object"
        assert tool.params_schema.get("additionalProperties") is False
    dotnet = catalog.tools["dotnet"]
    properties = dotnet.params_schema.get("properties")
    assert isinstance(properties, dict) and "sdk" in properties
    assert dotnet.params_schema.get("required") == ["sdk"]
    # python и node — только параметры, параметров у них пока нет (FR-IMG-04)
    for name in ("python", "node"):
        properties = catalog.tools[name].params_schema.get("properties")
        assert properties == {}


def test_tool_version_views(catalog: Catalog) -> None:
    """Вид версии: dotnet — метаданные поставщика, python и node — закреплены."""
    assert catalog.tools["dotnet"].version_kind is VersionKind.METADATA
    assert catalog.tools["dotnet"].version_source is not None
    assert catalog.tools["dotnet"].version_source.digest_algorithm.value == "sha512"
    for name in ("python", "node"):
        tool = catalog.tools[name]
        assert tool.version_kind is VersionKind.FIXED
        assert len(tool.releases) == 1 and tool.releases[0].default
    assert catalog.tools["python"].releases[0].version == "3.12.16"
    assert catalog.tools["node"].releases[0].version == "26.15.0"


def test_recipe_dockerfile_lines_are_deterministic(catalog: Catalog) -> None:
    """Строки Dockerfile идут детерминированно: COPY ассета первым, ENV отсортированы."""
    records: list[ToolRecord] = [*catalog.tools.values()]
    for record in records:
        lines = record.recipe.dockerfile
        assert lines, f"{record.id} has no dockerfile lines"
        copy_indexes = [i for i, step in enumerate(lines) if step.line.startswith("COPY assets/")]
        assert len(copy_indexes) == 1 and copy_indexes[0] == 0, record.id
        # Каждая строка с правами root идёт раньше смены на agent и не после неё
        agent_seen = False
        for step in lines:
            if step.user == "agent":
                agent_seen = True
            elif step.user == "root" and agent_seen:
                raise AssertionError(f"{record.id}: USER root after USER agent")
        env_lines = record.recipe.env_lines()
        assert env_lines == sorted(env_lines)
        assert env_lines == record.recipe.env_lines()  # повторный вызов — тот же порядок


def test_recipe_asset_placeholders_resolve(catalog: Catalog) -> None:
    """Ссылки {asset:id} в строках Dockerfile указывают на ассеты выпусков."""
    for record in catalog.tools.values():
        asset_ids = {asset.id for release in record.releases for asset in release.assets}
        if record.version_source is not None:
            asset_ids.add(record.version_source.asset_id)
        for step in record.recipe.dockerfile:
            if "{asset:" in step.line:
                placeholder = step.line.split("{asset:", 1)[1].split("}", 1)[0]
                assert placeholder in asset_ids


def test_all_asset_urls_are_official(catalog: Catalog) -> None:
    """Адреса ассетов ведут только на официальные источники дистрибутивов."""
    urls: list[str] = []
    for agent in catalog.agents.values():
        urls.extend(asset.url for release in agent.releases for asset in release.assets)
    for tool in catalog.tools.values():
        urls.extend(asset.url for release in tool.releases for asset in release.assets)
        if tool.version_source is not None:
            urls.append(tool.version_source.url)
    assert urls, "catalog has no asset urls"
    for url in urls:
        assert url.startswith(OFFICIAL_URL_PREFIXES), url


def test_tools_have_checks_and_instructions(catalog: Catalog) -> None:
    """Каждый инструмент имеет проверку версии и абзац инструкций агенту."""
    for tool in catalog.tools.values():
        assert tool.recipe.checks, tool.id
        assert all(check.command for check in tool.recipe.checks)
        assert tool.recipe.instructions.strip()
    dotnet_checks = catalog.tools["dotnet"].recipe.checks
    assert dotnet_checks[0].expect == "^{sdk}$"  # версия из параметров
    assert catalog.tools["python"].recipe.checks[0].expect == "^Python {version}$"
    assert catalog.tools["node"].recipe.checks[0].expect == "^v{version}$"


def test_network_contribution_lists_runtime_domains(catalog: Catalog) -> None:
    """Вклад в сеть: каталоги пакетов инструментов и порт сервера агента."""
    domains = {tool.id: tool.recipe.network.domains for tool in catalog.tools.values()}
    assert "api.nuget.org:443" in domains["dotnet"]
    assert "pypi.org:443" in domains["python"]
    assert "registry.npmjs.org:443" in domains["node"]
    assert catalog.agents["opencode"].recipe.network.ports == [4096]
