"""Выбор выпусков и подстановки в рецептах — чистые функции (4.5.3, 10.7.6).

Подстановки шаблонов каталога: `{<параметр>}` — `version`, `arch`, `port`,
`channel` и параметры инструмента; `{asset:<идентификатор>}` — путь ассета
внутри кита (`assets/<имя файла>` выбранного выпуска). Записи `${...}` —
переменные оболочки, подстановками не считаются (совпадает с проверками
загрузчика каталога).
"""

from __future__ import annotations

import json
import re
import shlex
from collections.abc import Mapping
from datetime import date
from typing import Any

import jsonschema  # type: ignore[import-untyped]  # заглушек типов нет
from pydantic import JsonValue

from sbx_studio.catalogs.models import (
    AssetArch,
    AssetDigest,
    Catalog,
    Recipe,
    RecipeAsset,
    RecipeCheck,
    Release,
    ToolRecord,
    VersionKind,
)
from sbx_studio.library.models import Image
from sbx_studio.render.ports import AssetRef
from sbx_studio.shared.problems import CodeError, ErrorBody

# Регулярные выражения подстановок — те же, что в загрузчике каталога.
TEMPLATE_PARAM = re.compile(r"(?<!\$)\{(\w+)\}")
TEMPLATE_ASSET = re.compile(r"(?<!\$)\{asset:([\w.-]+)\}")
# То же с захватом префикса `assets/`, чтобы не удваивать путь ассета.
TEMPLATE_WITH_PREFIX = re.compile(r"(?<!\$)(assets/)?\{asset:([\w.-]+)\}")


def select_release(releases: list[Release], pinned: str | None, *, what: str) -> Release | None:
    """Выпуск по закреплённой версии или по умолчанию; пусто, если выпусков нет."""
    if not releases:
        if pinned:
            raise _unknown_release(what, pinned)
        return None
    if pinned is None:
        defaults = [release for release in releases if release.default]
        if not defaults:
            raise CodeError(
                ErrorBody(
                    code="render.release_no_default",
                    params={"what": what},
                    technical=f"no default release for {what}",
                )
            )
        return defaults[0]
    for release in releases:
        if release.version == pinned:
            return release
    raise _unknown_release(what, pinned)


def _unknown_release(what: str, pinned: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.release_unknown",
            params={"what": what, "version": pinned},
            technical=f"release {pinned} is not in the catalog table for {what}",
        )
    )


def version_param_name(tool: ToolRecord) -> str | None:
    """Имя параметра, несущего версию: единственный обязательный или `version`.

    В записи каталога нет отдельного поля «имя параметра с версией», поэтому
    берётся единственный обязательный параметр схемы (у dotnet — `sdk`);
    если обязательных нет — параметр `version`. Имя есть у видов `metadata`
    и `release-table`; у `fixed` и `none` версия не параметр.
    """
    if tool.version_kind not in (VersionKind.METADATA, VersionKind.RELEASE_TABLE):
        return None
    properties = tool.params_schema.get("properties")
    required = tool.params_schema.get("required")
    if isinstance(required, list) and len(required) == 1:
        return str(required[0])
    if isinstance(properties, dict) and "version" in properties:
        return "version"
    return None


def pinned_tool_version(tool: ToolRecord, params: dict[str, JsonValue]) -> str | None:
    """Закреплённая версия инструмента с живыми метаданными (см. version_param_name)."""
    if tool.version_kind is not VersionKind.METADATA:
        return None
    name = version_param_name(tool)
    if name is None:
        return None
    return _as_version_string(params.get(name))


def apply_tool_overrides(
    image: Image, overrides: Mapping[str, str], *, catalog: Catalog | None = None
) -> Image:
    """Копия описания образа с подменёнными на одну сборку версиями инструментов.

    Запись инструмента становится ``{имя: {**параметры, <параметр версии>: значение}}``;
    имя параметра берётся из каталога через ``version_param_name`` (без каталога —
    ``version``). Документ образа в библиотеке не меняется (T-3.9.7).
    """
    if not overrides:
        return image
    resolved_catalog = catalog
    if resolved_catalog is None:
        from sbx_studio.catalogs.loader import load_catalogs

        resolved_catalog = load_catalogs()
    tools: list[Any] = []
    for entry in image.tools:
        if isinstance(entry, str):
            tool_name, options = entry, None
        elif isinstance(entry, dict) and len(entry) == 1:
            raw_name, raw_options = next(iter(entry.items()))
            tool_name = str(raw_name)
            options = raw_options if isinstance(raw_options, dict) else None
        else:
            tools.append(entry)
            continue
        if tool_name not in overrides:
            tools.append(entry)
            continue
        record = resolved_catalog.tools.get(tool_name)
        param_name = version_param_name(record) if record is not None else None
        updated = {**(options or {}), (param_name or "version"): overrides[tool_name]}
        tools.append({tool_name: updated})
    return image.model_copy(update={"tools": tools})


def _as_version_string(value: JsonValue | None) -> str | None:
    return value if isinstance(value, str) else None


def channel_of(version: str) -> str:
    """Линия версии для метаданных: первые два сегмента («10.0.405» -> «10.0»)."""
    parts = version.split(".")
    return ".".join(parts[:2])


def substitution_context(
    version: str | None,
    params: dict[str, JsonValue],
    port: int | None,
    arch: AssetArch,
) -> dict[str, str]:
    """Словарь подстановок: неявные параметры плюс параметры записи."""
    context: dict[str, str] = {"arch": arch.value}
    if version is not None:
        context["version"] = version
        context["channel"] = channel_of(version)
    if port is not None:
        context["port"] = str(port)
    return context | {key: _as_text(value) for key, value in params.items()}


def _as_text(value: JsonValue) -> str:
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False)


def asset_map(release: Release | None, arch: AssetArch) -> dict[str, RecipeAsset]:
    """Ассеты выпуска для архитектуры по идентификаторам (`{asset:<id>}`)."""
    if release is None:
        return {}
    return {asset.id: asset for asset in release.assets if asset.arch is arch}


def asset_ref(asset: RecipeAsset) -> AssetRef:
    """Ассет кита из ассета выпуска: цель — `assets/<имя файла>`."""
    return AssetRef(
        url=asset.url,
        digest=asset.digest.value,
        algorithm=asset.digest.algorithm.value,
        target=f"assets/{asset.name}",
        size=asset.size,
    )


def substitute(line: str, context: dict[str, str], assets: dict[str, RecipeAsset]) -> str:
    """Подставить параметры и ассеты; `${...}` не трогается; лишнее — ошибка.

    `{asset:<id>}` даёт путь ассета внутри кита — `assets/<имя файла>`; префикс
    в шаблоне строки захватывается вместе с подстановкой, чтобы не удвоиться.
    """
    errors: list[str] = []

    def replace_asset(match: re.Match[str]) -> str:
        asset_id = match.group(2)
        asset = assets.get(asset_id)
        if asset is None:
            errors.append(f"asset:{asset_id}")
            return match.group(0)
        return f"assets/{asset.name}"

    line = TEMPLATE_WITH_PREFIX.sub(replace_asset, line)
    for match in TEMPLATE_PARAM.finditer(line):
        name = match.group(1)
        if name not in context or not context[name]:
            errors.append(name)
            continue
        line = line.replace(match.group(0), context[name])
    if errors:
        raise CodeError(
            ErrorBody(
                code="render.template_unresolved",
                params={"names": ", ".join(sorted(set(errors)))},
                technical=f"template placeholders without values: {sorted(set(errors))}",
            )
        )
    return line


def render_dockerfile_lines(
    recipe: Recipe,
    context: dict[str, str],
    assets: dict[str, RecipeAsset],
    *,
    current_user: str | None,
) -> tuple[list[str], str | None, list[str]]:
    """Строки слоя Dockerfile: подстановки и переключения USER перед строками.

    Возвращает строки, текущего пользователя (следующая секция продолжает с
    него) и идентификаторы ассетов, на которые слой ссылается через
    `{asset:<id>}` — по сырым строкам, до подстановки.
    """
    rendered: list[str] = []
    referenced: list[str] = []
    user = current_user
    for step in recipe.dockerfile:
        referenced += TEMPLATE_ASSET.findall(step.line)
        if step.user is not None and step.user != user:
            rendered.append(f"USER {step.user}")
            user = step.user
        rendered.append(substitute(step.line, context, assets))
    return rendered, user, referenced


def render_check_lines(checks: list[RecipeCheck], context: dict[str, str]) -> list[str]:
    """Строки сценария проверок: `run-check <id> '<ожидание>' <команда>` (4.5.4, шаг 5)."""
    lines: list[str] = []
    for check in checks:
        expect = substitute(check.expect, context, {})
        command = substitute(check.command, context, {})
        words = " ".join(shlex.split(command))
        lines.append(f"run-check {check.id} {shlex.quote(expect)} {words}")
    return lines


def _metadata_context(tool: ToolRecord, version: str, arch: AssetArch) -> dict[str, str]:
    """Подстановки для адресов метаданных: канал, архитектура и параметр версии."""
    context = substitution_context(version, {}, None, arch)
    name = version_param_name(tool)
    if name is not None:
        context[name] = version
    return context


def metadata_url(tool: ToolRecord, version: str, arch: AssetArch) -> str:
    """Адрес живых метаданных выпусков с подставленными каналом и архитектурой."""
    if tool.version_source is None:
        return ""
    return substitute(tool.version_source.url, _metadata_context(tool, version, arch), {})


def metadata_asset_name(tool: ToolRecord, version: str, arch: AssetArch) -> str:
    """Имя файла ассета из шаблона `assetName` метаданных."""
    if tool.version_source is None:
        return ""
    return substitute(tool.version_source.asset_name, _metadata_context(tool, version, arch), {})


def parse_dotnet_metadata(
    payload: object, tool: ToolRecord, version: str, arch: AssetArch
) -> Release:
    """Разбор ответа метаданных выпусков .NET (`releases.json`) в выпуск каталога.

    Формат: `releases[].sdks[].version` + `files[]` с `name`, `url`, `hash`
    (SHA-512); имя файла сверяется с шаблоном `assetName` записи каталога.
    Источник данных — официальный releases.json канала (4.13.1).
    """
    if tool.version_source is None:
        raise CodeError(
            ErrorBody(
                code="render.metadata_no_source",
                params={"tool": tool.id},
                technical="metadata tool has no version source",
            )
        )
    expected_name = metadata_asset_name(tool, version, arch)
    if not isinstance(payload, dict):
        raise _metadata_malformed(tool, version, "payload is not an object")
    releases = payload.get("releases")
    if not isinstance(releases, list):
        raise _metadata_malformed(tool, version, "releases list is missing")
    for entry in releases:
        if not isinstance(entry, dict):
            continue
        sdks = entry.get("sdks")
        if not isinstance(sdks, list):
            continue
        for sdk in sdks:
            if not isinstance(sdk, dict) or sdk.get("version") != version:
                continue
            files = sdk.get("files")
            if not isinstance(files, list):
                continue
            for item in files:
                if not isinstance(item, dict) or item.get("name") != expected_name:
                    continue
                digest_value = item.get("hash")
                if not isinstance(digest_value, str) or not digest_value:
                    raise _metadata_malformed(tool, version, "file hash is missing")
                released_at = _parse_date(entry.get("release-date"))
                return Release(
                    version=version,
                    released_at=released_at,
                    assets=[
                        RecipeAsset(
                            id=tool.version_source.asset_id,
                            name=expected_name,
                            url=str(item.get("url") or ""),
                            digest=AssetDigest(
                                algorithm=tool.version_source.digest_algorithm,
                                value=digest_value,
                            ),
                            arch=arch,
                        )
                    ],
                )
    raise _metadata_malformed(tool, version, f"file {expected_name} not found")


def _parse_date(value: object) -> date | None:
    """Дата выпуска из метаданных («2026-12-08»); не дата — None."""
    if not isinstance(value, str):
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def _metadata_malformed(tool: ToolRecord, version: str, reason: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.metadata_malformed",
            params={"tool": tool.id, "version": version, "reason": reason},
            technical=f"dotnet releases.json for {version}: {reason}",
        )
    )


def validate_params(tool: ToolRecord, params: dict[str, Any]) -> None:
    """Параметры инструмента из образа против схемы записи каталога (FR-IMG-08)."""
    try:
        jsonschema.validate(instance=params, schema=tool.params_schema)
    except jsonschema.ValidationError as error:
        raise CodeError(
            ErrorBody(
                code="render.tool_params_invalid",
                params={"tool": tool.id, "reason": error.message},
                technical=f"tool params do not match the catalog schema: {error.message}",
            )
        ) from error
