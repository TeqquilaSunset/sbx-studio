"""Загрузчик встроенных каталогов: YAML как данные плюс проверки (10.7.6).

Расширение подключаемыми записями (D-14) позже добавит второй источник данных
с тем же набором правил; сами правила собраны здесь и в `build_catalog`.
"""

from __future__ import annotations

import re
from importlib.resources import files as package_files
from importlib.resources.abc import Traversable

import jsonschema  # type: ignore[import-untyped]  # заглушек типов нет в зависимостях
from pydantic import JsonValue
from ruamel.yaml import YAML
from ruamel.yaml.error import YAMLError

from sbx_studio.catalogs.models import (
    AgentRecord,
    AssetArch,
    Catalog,
    DigestAlgorithm,
    Recipe,
    Release,
    ToolRecord,
    VersionKind,
)
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue

_ID = re.compile(r"^[a-z][a-z0-9-]*$")
_FILENAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+@-]*$")
_ENV_KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_VERSION = re.compile(r"^[0-9]+(\.[0-9]+)+$")
_HEX_LENGTH: dict[DigestAlgorithm, int] = {DigestAlgorithm.SHA256: 64, DigestAlgorithm.SHA512: 128}
_TEMPLATE_PARAM = re.compile(r"(?<!\$)\{(\w+)\}")
_TEMPLATE_ASSET = re.compile(r"(?<!\$)\{asset:([\w.-]+)\}")
# Неявные параметры шаблонов; port допустим, только если у записи есть сервер.
_IMPLICIT_PARAMS = frozenset({"version", "arch", "channel"})
_ALL_ARCHES = frozenset({AssetArch.X64, AssetArch.ARM64})


class _Rules:
    """Копилка замечаний одного файла данных; тело ошибки называет файл.

    Пояснение разработчику каталога — английский технический текст — уходит
    в `technical` тела ошибки; в подробностях остаются коды и параметры,
    чтобы интерфейс переводил их по словарю, а не показывал чужой текст.
    """

    def __init__(self, source: str) -> None:
        self._source = source
        self._issues: list[Issue] = []
        self._notes: list[str] = []

    def add(self, key: str, code: str, note: str, **params: JsonValue) -> None:
        self._issues.append(Issue(key=key, code=code, params=params))
        shown = ", ".join(f"{name}={value!r}" for name, value in params.items())
        self._notes.append(
            f"{key}: {code} ({shown}) — {note}" if shown else f"{key}: {code} — {note}"
        )

    def raise_if_any(self) -> None:
        if self._issues:
            raise CodeError(
                ErrorBody(
                    code="catalog.invalid",
                    technical=f"catalog data is invalid: {self._source}: " + "; ".join(self._notes),
                    details=self._issues,
                )
            )


def _check_digest(rules: _Rules, key: str, algorithm: DigestAlgorithm, value: str) -> None:
    if not re.fullmatch(rf"[0-9a-f]{{{_HEX_LENGTH[algorithm]}}}", value):
        rules.add(
            key,
            "catalog.digest.malformed",
            f"digest value is not {algorithm.value} hex ({_HEX_LENGTH[algorithm]} chars)",
            algorithm=algorithm.value,
        )


def _check_url(rules: _Rules, key: str, url: str) -> None:
    if not url.startswith("https://"):
        rules.add(key, "catalog.url.insecure", "asset url must use https")


def _check_filename(rules: _Rules, key: str, name: str) -> None:
    if not _FILENAME.fullmatch(name):
        rules.add(key, "catalog.filename.malformed", "asset name must be a plain filename")


def _check_release(rules: _Rules, record_key: str, release: Release, index: int) -> None:
    local = f"{record_key}.releases[{index}]"
    if not _VERSION.fullmatch(release.version):
        rules.add(
            f"{local}.version", "catalog.release.version", "release version is not a.b.c numbers"
        )
    if not release.assets:
        rules.add(local, "catalog.assets.empty", "release has no assets")
    seen: set[tuple[str, str]] = set()
    by_id: dict[str, set[AssetArch]] = {}
    for i, asset in enumerate(release.assets):
        asset_key = f"{local}.assets[{i}]"
        pair = (asset.id, asset.arch.value)
        if pair in seen:
            rules.add(asset_key, "catalog.assets.duplicate", "duplicate asset id and arch")
        seen.add(pair)
        if not _ID.fullmatch(asset.id):
            rules.add(asset_key, "catalog.asset.id", "asset id must be lowercase-dashed")
        _check_filename(rules, f"{asset_key}.name", asset.name)
        _check_url(rules, f"{asset_key}.url", asset.url)
        _check_digest(
            rules, f"{asset_key}.digest.value", asset.digest.algorithm, asset.digest.value
        )
        by_id.setdefault(asset.id, set()).add(asset.arch)
    # Каждый идентификатор ассета в выпуске покрывает обе архитектуры.
    for asset_id, arches in by_id.items():
        missing = _ALL_ARCHES - arches
        if missing:
            rules.add(
                local,
                "catalog.assets.arch.missing",
                "asset covers only some architectures",
                asset=asset_id,
                missing=",".join(sorted(arch.value for arch in missing)),
            )


def _check_placeholders(rules: _Rules, key: str, line: str, params: frozenset[str]) -> None:
    for match in _TEMPLATE_PARAM.finditer(line):
        name = match.group(1)
        if name not in params | _IMPLICIT_PARAMS:
            rules.add(key, "catalog.template.param", "unknown placeholder in template", name=name)
    for match in _TEMPLATE_ASSET.finditer(line):
        # Идентификатор ассета проверяет вызывающий: он знает набор выпусков.
        if not _ID.fullmatch(match.group(1)):
            rules.add(
                key,
                "catalog.template.asset",
                "asset placeholder must be lowercase-dashed",
                name=match.group(1),
            )


def _check_recipe(
    rules: _Rules,
    record_key: str,
    recipe: Recipe,
    params: frozenset[str],
    asset_ids: frozenset[str],
    require_checks: bool,
) -> None:
    for i, step in enumerate(recipe.dockerfile):
        step_key = f"{record_key}.recipe.dockerfile[{i}]"
        if not step.line.strip():
            rules.add(step_key, "catalog.dockerfile.line", "dockerfile line is empty")
        _check_placeholders(rules, step_key, step.line, params)
        for match in _TEMPLATE_ASSET.finditer(step.line):
            if match.group(1) not in asset_ids:
                rules.add(
                    step_key,
                    "catalog.template.asset.unknown",
                    "asset placeholder has no matching release asset",
                    name=match.group(1),
                )
    check_ids: set[str] = set()
    for i, check in enumerate(recipe.checks):
        check_key = f"{record_key}.recipe.checks[{i}]"
        if check.id in check_ids:
            rules.add(check_key, "catalog.checks.duplicate", "duplicate check id")
        check_ids.add(check.id)
        _check_placeholders(rules, f"{check_key}.command", check.command, params)
        _check_placeholders(rules, f"{check_key}.expect", check.expect, params)
        try:
            re.compile(check.expect)
        except re.error:
            rules.add(f"{check_key}.expect", "catalog.check.expect", "expect is not a regex")
    if require_checks and not recipe.checks:
        rules.add(
            f"{record_key}.recipe.checks",
            "catalog.checks.empty",
            "tool has no version check",
        )
    _check_placeholders(rules, f"{record_key}.recipe.instructions", recipe.instructions, params)
    for env_key in recipe.env:
        if not _ENV_KEY.fullmatch(env_key):
            rules.add(
                f"{record_key}.recipe.env.{env_key}",
                "catalog.env.key",
                "env key is not a valid name",
            )
    for i, domain in enumerate(recipe.network.domains):
        domain_key = f"{record_key}.recipe.network.domains[{i}]"
        host, sep, port = domain.partition(":")
        if not host or "/" in host or "://" in domain:
            rules.add(domain_key, "catalog.domain.malformed", "domain is not host[:port]")
        if sep and (not port.isdigit() or not 1 <= int(port) <= 65535):
            rules.add(domain_key, "catalog.domain.port", "port is out of range", port=port)
    for i, network_port in enumerate(recipe.network.ports):
        if not 1 <= network_port <= 65535:
            rules.add(
                f"{record_key}.recipe.network.ports[{i}]",
                "catalog.port.range",
                "port is out of range",
            )


def _release_asset_ids(releases: list[Release]) -> frozenset[str]:
    return frozenset(asset.id for release in releases for asset in release.assets)


def _check_english_texts(
    rules: _Rules, record_key: str, title_en: str | None, summary_en: str | None
) -> None:
    """Встроенный каталог обязан нести английские тексты для интерфейса."""
    for field, value in (("titleEn", title_en), ("summaryEn", summary_en)):
        if value is None or not value.strip():
            rules.add(
                f"{record_key}.{field}",
                "catalog.translation.missing",
                "built-in catalog requires English text",
                field=field,
            )


def _check_english_schema(rules: _Rules, record_key: str, schema: dict[str, JsonValue]) -> None:
    """Подписи и пояснения свойств формы встроенного инструмента — на двух языках."""
    properties = schema.get("properties")
    if not isinstance(properties, dict):
        return
    for name, raw in properties.items():
        if not isinstance(raw, dict):
            continue
        for base in ("title", "description"):
            value = raw.get(base)
            english = raw.get(f"{base}En")
            if isinstance(value, str) and (not isinstance(english, str) or not english.strip()):
                rules.add(
                    f"{record_key}.paramsSchema.properties.{name}.{base}En",
                    "catalog.translation.missing",
                    "built-in catalog requires English text",
                    field=f"{base}En",
                )


def _check_agent(
    rules: _Rules, record_key: str, agent: AgentRecord, *, require_english: bool
) -> None:
    if require_english:
        _check_english_texts(rules, record_key, agent.title_en, agent.summary_en)
    if agent.id != record_key:
        rules.add(f"{record_key}.id", "catalog.id.mismatch", "record id differs from catalog key")
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", agent.base_template.digest):
        rules.add(
            f"{record_key}.baseTemplate.digest",
            "catalog.template.digest",
            "base template digest must be a sha256 manifest digest",
        )
    if agent.server_port is not None and not 1 <= agent.server_port <= 65535:
        rules.add(f"{record_key}.serverPort", "catalog.port.range", "port is out of range")
    if agent.version_kind is VersionKind.NONE:
        if agent.releases:
            rules.add(
                f"{record_key}.releases",
                "catalog.releases.unexpected",
                "agent has no versions",
            )
        if agent.server_port is not None:
            rules.add(f"{record_key}.serverPort", "catalog.port.unexpected", "agent has no server")
    else:
        if agent.version_kind is VersionKind.RELEASE_TABLE:
            if not agent.releases:
                rules.add(
                    f"{record_key}.releases",
                    "catalog.releases.empty",
                    "release table is empty",
                )
            defaults = [release for release in agent.releases if release.default]
            if len(defaults) != 1:
                rules.add(
                    f"{record_key}.releases",
                    "catalog.releases.default",
                    "exactly one release must be default",
                )
        for i, release in enumerate(agent.releases):
            _check_release(rules, record_key, release, i)
    params = frozenset({"port"}) if agent.server_port is not None else frozenset()
    _check_recipe(
        rules,
        record_key,
        agent.recipe,
        params=params,
        asset_ids=_release_asset_ids(agent.releases),
        require_checks=False,
    )


def _check_tool(rules: _Rules, record_key: str, tool: ToolRecord, *, require_english: bool) -> None:
    if require_english:
        _check_english_texts(rules, record_key, tool.title_en, tool.summary_en)
        _check_english_schema(rules, record_key, tool.params_schema)
    if tool.id != record_key:
        rules.add(f"{record_key}.id", "catalog.id.mismatch", "record id differs from catalog key")
    schema_valid = True
    try:
        jsonschema.Draft202012Validator.check_schema(tool.params_schema)
    except jsonschema.SchemaError as error:
        schema_valid = False
        rules.add(
            f"{record_key}.paramsSchema", "catalog.schema.invalid", f"invalid JSON Schema: {error}"
        )
    if tool.params_schema.get("type") != "object":
        rules.add(
            f"{record_key}.paramsSchema.type",
            "catalog.schema.object",
            "params schema must describe an object",
        )
    if tool.params_schema.get("additionalProperties") is True:
        rules.add(
            f"{record_key}.paramsSchema.additionalProperties",
            "catalog.schema.closed",
            "unknown params must be rejected",
        )
    # Проверять значения по негодной схеме нельзя: сам разбор схемы уронит проверку.
    if schema_valid:
        try:
            jsonschema.validate(tool.default_params, tool.params_schema)
        except jsonschema.ValidationError as error:
            rules.add(
                f"{record_key}.defaultParams",
                "catalog.defaults.invalid",
                f"defaults do not match params schema: {error.message}",
            )
    if tool.version_kind is VersionKind.METADATA:
        if tool.version_source is None:
            rules.add(
                f"{record_key}.versionSource",
                "catalog.source.missing",
                "metadata version kind requires a version source",
            )
        defaults = [release for release in tool.releases if release.default]
        if len(defaults) > 1:
            rules.add(
                f"{record_key}.releases",
                "catalog.releases.default",
                "at most one release may be default",
            )
    elif tool.version_kind is VersionKind.FIXED:
        if len(tool.releases) != 1:
            rules.add(
                f"{record_key}.releases",
                "catalog.releases.single",
                "fixed version needs one release",
            )
        elif not tool.releases[0].default:
            rules.add(
                f"{record_key}.releases[0]",
                "catalog.releases.default",
                "pinned release must be default",
            )
    else:
        rules.add(f"{record_key}.versionKind", "catalog.kind.tool", "tools need a version")
    params = frozenset(tool.default_params)
    if tool.version_source is not None:
        source_key = f"{record_key}.versionSource"
        _check_url(rules, f"{source_key}.url", tool.version_source.url)
        _check_placeholders(rules, f"{source_key}.url", tool.version_source.url, params)
        if not _ID.fullmatch(tool.version_source.asset_id):
            rules.add(
                f"{source_key}.assetId", "catalog.asset.id", "asset id must be lowercase-dashed"
            )
        # assetName — шаблон с подстановками; скобки заменяем, остальное должно быть именем файла
        _check_placeholders(
            rules, f"{source_key}.assetName", tool.version_source.asset_name, params
        )
        resolved_name = re.sub(r"\{[^}]+\}", "x", tool.version_source.asset_name)
        _check_filename(rules, f"{source_key}.assetName", resolved_name)
    for i, release in enumerate(tool.releases):
        _check_release(rules, record_key, release, i)
    asset_ids = _release_asset_ids(tool.releases)
    if tool.version_source is not None:
        asset_ids |= frozenset({tool.version_source.asset_id})
    _check_recipe(
        rules,
        record_key,
        tool.recipe,
        params=params,
        asset_ids=asset_ids,
        require_checks=True,
    )


def build_catalog(
    agents_data: object, tools_data: object, *, require_english: bool = False
) -> Catalog:
    """Проверяет разобранные данные и собирает каталог; ошибки — с кодами и ключами.

    `require_english` включает требование английских текстов (встроенный каталог);
    у сторонних записей их можно не давать — интерфейс покажет русский текст.
    """
    catalog = _validate_shape(agents_data, "agents", "agents.yaml")
    tools = _validate_shape(tools_data, "tools", "tools.yaml")
    try:
        agent_records = {key: AgentRecord.model_validate(value) for key, value in catalog.items()}
        tool_records = {key: ToolRecord.model_validate(value) for key, value in tools.items()}
    except ValueError as error:
        raise CodeError(
            ErrorBody(
                code="catalog.invalid",
                technical=f"catalog record does not match schema: {error}",
            )
        ) from error
    agents_rules = _Rules("agents.yaml")
    for key, agent in agent_records.items():
        _check_agent(agents_rules, key, agent, require_english=require_english)
    agents_rules.raise_if_any()
    tools_rules = _Rules("tools.yaml")
    for key, tool in tool_records.items():
        _check_tool(tools_rules, key, tool, require_english=require_english)
    tools_rules.raise_if_any()
    return Catalog(agents=agent_records, tools=tool_records)


def _validate_shape(data: object, root: str, source: str) -> dict[str, object]:
    """Корень файла — отображение записей; Pydantic разбирает значения позже."""
    if not isinstance(data, dict) or not isinstance(data.get(root), dict):
        raise CodeError(
            ErrorBody(
                code="catalog.invalid",
                technical=f"{source} must be a mapping with a '{root}' key",
            )
        )
    records = data[root]
    if not isinstance(records, dict) or not all(isinstance(k, str) for k in records):
        raise CodeError(
            ErrorBody(
                code="catalog.invalid",
                technical=f"{source}: '{root}' must map string ids to records",
            )
        )
    return records


def _read_yaml(source: Traversable, name: str) -> object:
    try:
        with source.open("rb") as handle:
            return YAML(typ="safe", pure=True).load(handle)
    except (OSError, YAMLError) as error:
        raise CodeError(
            ErrorBody(code="catalog.invalid", technical=f"cannot read {name}: {error}")
        ) from error


def load_catalogs(data_dir: Traversable | None = None) -> Catalog:
    """Читает встроенные YAML-файлы каталогов и проверяет их (тест: данные грузятся).

    `data_dir` подменяется в тестах; по умолчанию — `sbx_studio/catalogs/data`.
    """
    if data_dir is None:
        data_dir = package_files("sbx_studio.catalogs") / "data"
    agents_data = _read_yaml(data_dir / "agents.yaml", "agents.yaml")
    tools_data = _read_yaml(data_dir / "tools.yaml", "tools.yaml")
    return build_catalog(agents_data, tools_data, require_english=True)
