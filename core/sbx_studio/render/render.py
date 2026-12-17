"""Рендер — чистая функция: разобранные модели в файлы кита (10.8, T-1.6.2).

Вход: описание образа, каталоги (модели `sbx_studio.catalogs`), группы,
провайдер, сертификаты, архитектура и, при живых метаданных, разрешённые
выпуски. Выход: `RenderResult` — файлы кита (kit.yaml, Dockerfile, сценарий
проверок, инструкции агента, конфигурация агента), перечень ассетов и хеши
входов. Правила детерминированности: ни времени, ни случайных значений, ни
машинных путей; порядок списков осмысленный или отсортированный; LF и
завершающий перевод строки в каждом файле; UTF-8. Формат кита — v3
(`docker/sandbox-kit:3`), образец — репозиторий sbx-opencode, спецификация —
docker/sandbox-kit-spec. Сборочная песочница сети не имеет, поэтому дистрибутивы
инструментов входят в кит ассетами, скачанными на хост по хешу (рецепты
каталога вшивают их через COPY).
"""

from __future__ import annotations

import io
import json
import re
from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Any

from pydantic import JsonValue
from ruamel.yaml import YAML
from ruamel.yaml.comments import CommentedSeq
from ruamel.yaml.scalarstring import FoldedScalarString

from sbx_studio.catalogs.models import (
    AssetArch,
    Catalog,
    Recipe,
    RecipeAsset,
    Release,
    ToolRecord,
    VersionKind,
)
from sbx_studio.library.models import Image, ImageVolume
from sbx_studio.render.ports import AssetRef, CertificateSource, GroupSource, ProviderSource
from sbx_studio.render.sources import hash_model as _hash_model
from sbx_studio.render.sources import source_inputs
from sbx_studio.render.versions import (
    asset_map,
    asset_ref,
    pinned_tool_version,
    render_check_lines,
    render_dockerfile_lines,
    select_release,
    substitute,
    substitution_context,
    validate_params,
    version_param_name,
)
from sbx_studio.shared.problems import CodeError, ErrorBody

# Заголовок синтаксиса buildx — первая строка kit.yaml (образец кита v3).
KIT_SYNTAX_LINE = "# syntax=docker/sandbox-kit:3"

# Имя манифеста рендера; пишется рядом с файлами кита (10.8).
RENDER_MANIFEST_NAME = "render.json"

# Файлы кита, создаваемые всегда; полный набор зависит от образа.
KIT_DESCRIPTOR_NAME = "kit.yaml"
KIT_DOCKERFILE_NAME = "kit.dockerfile"
KIT_CHECKS_NAME = "checks.sh"
KIT_INSTRUCTIONS_NAME = "instructions.md"

# Префикс путей ассетов внутри кита (5.2.6).
ASSETS_PREFIX = "assets/"
# Подкаталог сертификатов внутри кита и в библиотеке (5.2.6).
CERTS_SUBDIR = "certs/"

# Типы capabilities — образец кита v3 и spec docker/sandbox-kit-spec.
_CAP_SBX = "com.docker.sandbox/sbx@1"
_CAP_NETWORK_POLICY = "com.docker.sandbox/network-policy@1"
_CAP_VOLUME = "com.docker.sandbox/volume@1"


@dataclass(frozen=True)
class AgentConfigPlacement:
    """Куда рендер кладёт конфигурацию агента: путь в ките и путь в образе.

    Пока каталог не несёт сведений о конфигурации агента, размещение — часть
    адаптера агента внутри рендера; при расширении каталога переезжает туда.
    """

    kit_path: str
    image_path: str


# Адаптеры агентов: конфигурация генерируется рендером из провайдера (5.2.3).
_AGENT_CONFIGS: dict[str, AgentConfigPlacement] = {
    "opencode": AgentConfigPlacement(
        kit_path="agent/opencode.json",
        image_path="/home/agent/.config/opencode/opencode.json",
    ),
}


@dataclass(frozen=True)
class AllowHostSource:
    """Хост разрешённой сети и откуда он пришёл (FR-NET-01).

    ``source``: ``group`` — сетевая группа, ``allow`` — отдельная запись
    (``network.allow`` или домен рецепта инструмента/агента), ``hostService`` —
    доступ к службе хоста (``network.hostServices`` или провайдер). ``ref`` —
    идентификатор источника: имя группы, ключ блока или ``provider:<имя>`` /
    ``tool:<имя>`` / ``agent:<вид>``.
    """

    host: str
    source: str
    ref: str


_ENV_INSTRUCTION_RE = re.compile(r"^ENV\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$")


def _dockerfile_env(line: str) -> tuple[str, str] | None:
    """Инструкция ``ENV KEY=VALUE`` строки рецепта; прочие строки — ``None``."""
    match = _ENV_INSTRUCTION_RE.match(line.strip())
    if match is None:
        return None
    value = match.group(2).strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        value = value[1:-1]
    return match.group(1), value


def _recipe_env(recipe: Recipe) -> dict[str, str]:
    """Итоговые переменные рецепта в порядке строк ENV Dockerfile.

    Сначала переменные ``recipe.env`` (рендер пишет их отсортированными), затем
    инструкции ``ENV`` из строк рецепта в их порядке; позже перекрывает раньше.
    """
    env: dict[str, str] = {key: recipe.env[key] for key in sorted(recipe.env)}
    for step in recipe.dockerfile:
        parsed = _dockerfile_env(step.line)
        if parsed is not None:
            env[parsed[0]] = parsed[1]
    return env


@dataclass(frozen=True)
class EnvLayer:
    """Переменные слоя рецепта и его источник (``agent:<id>`` / ``tool:<id>``).

    ``pre_env`` — то, что рендер пишет строками ENV перед слоем; ``env`` —
    итоговые переменные слоя вместе с инструкциями ENV внутри Dockerfile.
    """

    source: str
    pre_env: dict[str, str]
    env: dict[str, str]


def collect_env_layers(image: Image, catalog: Catalog) -> list[EnvLayer]:
    """Переменные слоёв образа в порядке Dockerfile: агент, затем инструменты.

    Общий источник с рендером (FR-ENV-03): те же записи каталога и тот же
    порядок, что при записи строк ENV. Переменные самого образа добавляются
    после слоёв — их перекрывает последняя запись.
    """
    layers: list[EnvLayer] = []
    agent = catalog.agents.get(image.agent.kind)
    if agent is None:
        raise CodeError(
            ErrorBody(
                code="render.agent_unknown",
                params={"agent": image.agent.kind},
                technical=f"agent {image.agent.kind} is not in the catalog",
            )
        )
    layers.append(
        EnvLayer(
            source=f"agent:{agent.id}",
            pre_env=dict(agent.recipe.env),
            env=_recipe_env(agent.recipe),
        )
    )
    for entry in image.tools:
        tool_name, _ = _parse_tool_entry(entry)
        record = catalog.tools.get(tool_name)
        if record is None:
            raise CodeError(
                ErrorBody(
                    code="render.tool_unknown",
                    params={"tool": tool_name},
                    technical=f"tool {tool_name} is not in the catalog",
                )
            )
        layers.append(
            EnvLayer(
                source=f"tool:{record.id}",
                pre_env=dict(record.recipe.env),
                env=_recipe_env(record.recipe),
            )
        )
    return layers


def collect_allow_host_sources(
    *,
    image: Image,
    groups: Sequence[GroupSource],
    provider: ProviderSource | None,
    recipe: Sequence[tuple[str, str]] = (),
) -> list[AllowHostSource]:
    """Все разрешённые хосты образа одним списком — общий источник с рендером.

    Порядок значимости источника при совпадении хоста: группа, отдельная
    запись образа, служба хоста образа/провайдера, затем домены рецептов.
    Список отсортирован и без дублей — ровно как ``allow`` в kit.yaml.
    """
    contributions: list[tuple[str, str, Sequence[str]]] = []
    for group in groups:
        contributions.append(("group", group.name, group.model.hosts))
    contributions.append(("allow", "network.allow", image.network.allow))
    contributions.append(("hostService", "network.hostServices", image.network.host_services))
    if provider is not None:
        contributions.append(
            ("hostService", f"provider:{provider.name}", provider.model.network.host_services)
        )
    for host, ref in recipe:
        contributions.append(("allow", ref, (host,)))
    seen: dict[str, AllowHostSource] = {}
    for source, ref, hosts in contributions:
        for host in hosts:
            if host and host not in seen:
                seen[host] = AllowHostSource(host=host, source=source, ref=ref)
    return sorted(seen.values(), key=lambda item: item.host)


@dataclass(frozen=True)
class RenderResult:
    """Выход рендера: файлы кита, ассеты и хеши входов."""

    name: str
    # Относительный путь внутри кита -> содержание (LF, завершающий перевод строки).
    files: dict[str, str]
    # Перечень ассетов: адрес, хеш, целевой путь; скачивает отдельный шаг.
    assets: tuple[AssetRef, ...]
    # Хеши входов по идентификаторам: "image", "group.<id>", "provider",
    # "certificate.<name>", "catalog", "arch".
    inputs: dict[str, str]
    # Идентификатор провайдера (имя файла), если задан.
    provider_name: str | None


@dataclass(frozen=True)
class _Layer:
    """Собранный слой образа: агент или один инструмент."""

    record_id: str
    version: str | None
    provides: str | None
    base_from: str | None  # только у слоя агента: строка FROM базового шаблона
    dockerfile: list[str]
    final_user: str | None
    asset_ids: list[str]
    checks: list[str]
    env: dict[str, str]
    domains: list[str]
    paragraph: str
    assets: dict[str, RecipeAsset]


def render_image(
    *,
    name: str,
    image: Image,
    catalog: Catalog,
    groups: list[GroupSource],
    provider: ProviderSource | None,
    certificates: list[CertificateSource],
    arch: AssetArch = AssetArch.X64,
    metadata_releases: dict[str, Release] | None = None,
) -> RenderResult:
    """Собрать кит образа. Ошибки рецептов и версий — CodeError с кодами render.*."""
    resolved: dict[str, Release] = metadata_releases or {}
    agent = _agent_layer(catalog, image, arch)
    layers = [agent]
    layers += _tool_layers(catalog, image, arch, resolved, agent.final_user)
    # Переменные слоёв — из общего сборщика (то же, что читает эффективные переменные).
    env_layers = collect_env_layers(image, catalog)
    layers = [
        replace(layer, env=env_layer.pre_env)
        for layer, env_layer in zip(layers, env_layers, strict=True)
    ]

    assets = _with_certificate_assets(_collect_assets(layers), certificates)
    recipe: list[tuple[str, str]] = [
        (domain, f"agent:{agent.record_id}") for domain in agent.domains
    ]
    recipe += [
        (domain, f"tool:{layer.record_id}") for layer in layers[1:] for domain in layer.domains
    ]
    allow = [
        entry.host
        for entry in collect_allow_host_sources(
            image=image, groups=groups, provider=provider, recipe=recipe
        )
    ]
    deny = _sorted_hosts(image.network.deny)

    sources = source_inputs(
        image=image, groups=groups, provider=provider, certificates=certificates
    )
    inputs: dict[str, str] = {
        "image": sources.image,
        "catalog": _hash_model(catalog),
        "arch": arch.value,
    }
    for group_name, group_hash in sources.groups.items():
        inputs[f"group.{group_name}"] = group_hash
    if sources.provider is not None:
        inputs["provider"] = sources.provider["sha256"]
    for certificate_name, certificate_hash in sources.certificates.items():
        inputs[f"certificate.{certificate_name}"] = certificate_hash

    files: dict[str, str] = {
        KIT_DESCRIPTOR_NAME: _kit_yaml(name, image, layers, allow, deny),
        KIT_DOCKERFILE_NAME: _dockerfile(
            name,
            image,
            layers,
            certificates,
            with_config=provider is not None and image.agent.kind in _AGENT_CONFIGS,
        ),
        KIT_CHECKS_NAME: _checks(name, image, layers, groups, certificates),
        KIT_INSTRUCTIONS_NAME: _instructions(name, image, layers),
    }
    if provider is not None and image.agent.kind in _AGENT_CONFIGS:
        files[_AGENT_CONFIGS[image.agent.kind].kit_path] = opencode_config(provider)

    return RenderResult(
        name=name,
        files=files,
        assets=tuple(assets),
        inputs=inputs,
        provider_name=provider.name if provider else None,
    )


def _agent_layer(catalog: Catalog, image: Image, arch: AssetArch) -> _Layer:
    """Слой агента: базовый шаблон с digest, выпуск из таблицы, рецепт каталога."""
    record = catalog.agents.get(image.agent.kind)
    if record is None:
        raise CodeError(
            ErrorBody(
                code="render.agent_unknown",
                params={"agent": image.agent.kind},
                technical=f"agent {image.agent.kind} is not in the catalog",
            )
        )
    release = select_release(record.releases, image.agent.release, what=f"agent {record.id}")
    port = image.server.port if record.server_port is not None else None
    context = substitution_context(release.version if release else None, {}, port, arch)
    assets = asset_map(release, arch)
    dockerfile, final_user, asset_ids = render_dockerfile_lines(
        record.recipe, context, assets, current_user=None
    )
    version = release.version if release else None
    return _Layer(
        record_id=record.id,
        version=version,
        provides=f"{record.id}@{version}" if version else None,
        base_from=record.base_template.from_line(),
        dockerfile=dockerfile,
        final_user=final_user,
        asset_ids=asset_ids,
        checks=render_check_lines(record.recipe.checks, context),
        env=dict(record.recipe.env),
        domains=list(record.recipe.network.domains),
        paragraph=substitute(record.recipe.instructions, context, assets),
        assets=assets,
    )


def _tool_layers(
    catalog: Catalog,
    image: Image,
    arch: AssetArch,
    resolved: dict[str, Release],
    current_user: str | None,
) -> list[_Layer]:
    """Слои инструментов в порядке образа; параметры против схемы записи (FR-IMG-08)."""
    layers: list[_Layer] = []
    user = current_user
    for entry in image.tools:
        tool_name, options = _parse_tool_entry(entry)
        record = catalog.tools.get(tool_name)
        if record is None:
            raise CodeError(
                ErrorBody(
                    code="render.tool_unknown",
                    params={"tool": tool_name},
                    technical=f"tool {tool_name} is not in the catalog",
                )
            )
        params: dict[str, JsonValue] = {**record.default_params, **(options or {})}
        validate_params(record, params)
        release = _tool_release(record, params, resolved)
        version = release.version if release else None
        context = substitution_context(version, params, None, arch)
        assets = asset_map(release, arch)
        dockerfile, user, asset_ids = render_dockerfile_lines(
            record.recipe, context, assets, current_user=user
        )
        layers.append(
            _Layer(
                record_id=record.id,
                version=version,
                provides=f"{record.id}@{version}" if version else None,
                base_from=None,
                dockerfile=dockerfile,
                final_user=user,
                asset_ids=asset_ids,
                checks=render_check_lines(record.recipe.checks, context),
                env=dict(record.recipe.env),
                domains=list(record.recipe.network.domains),
                paragraph=substitute(record.recipe.instructions, context, assets),
                assets=assets,
            )
        )
    return layers


def _parse_tool_entry(entry: str | dict[str, Any]) -> tuple[str, dict[str, Any] | None]:
    """Инструмент образа: имя или `{имя: параметры}` (5.2.5)."""
    if isinstance(entry, str):
        return entry, None
    if len(entry) != 1:
        raise CodeError(
            ErrorBody(
                code="render.tool_entry_invalid",
                technical="tool entry must be a name or a single-key mapping",
            )
        )
    tool_name, options = next(iter(entry.items()))
    return tool_name, options


def _tool_release(
    record: ToolRecord, params: dict[str, JsonValue], resolved: dict[str, Release]
) -> Release | None:
    """Выпуск инструмента: закреплённый из таблицы, из метаданных или по умолчанию."""
    pinned = pinned_tool_version(record, params)
    if record.version_kind is VersionKind.METADATA and pinned is not None:
        in_catalog = next((item for item in record.releases if item.version == pinned), None)
        if in_catalog is not None:
            return in_catalog
        release = resolved.get(record.id)
        if release is not None and release.version == pinned:
            return release
        raise CodeError(
            ErrorBody(
                code="render.release_unresolved",
                params={"tool": record.id, "version": pinned},
                hints=["render.hint.metadata"],
                technical=f"release {pinned} for {record.id} needs live release metadata",
            )
        )
    if record.version_kind is VersionKind.RELEASE_TABLE:
        param_name = version_param_name(record)
        chosen = params.get(param_name) if param_name is not None else None
        if isinstance(chosen, str):
            return select_release(record.releases, chosen, what=f"tool {record.id}")
    return select_release(record.releases, None, what=f"tool {record.id}")


def _collect_assets(layers: list[_Layer]) -> list[AssetRef]:
    """Ассеты, на которые ссылаются рецепты; конфликт целей по хешу — ошибка."""
    collected: dict[str, AssetRef] = {}
    for layer in layers:
        for asset_id in layer.asset_ids:
            asset = layer.assets.get(asset_id)
            if asset is None:
                raise CodeError(
                    ErrorBody(
                        code="render.asset_missing",
                        params={"asset": asset_id, "layer": layer.record_id},
                        technical=f"recipe references asset {asset_id} without a release asset",
                    )
                )
            ref = asset_ref(asset)
            known = collected.get(ref.target)
            if known is not None:
                if known.digest != ref.digest or known.algorithm != ref.algorithm:
                    raise CodeError(
                        ErrorBody(
                            code="render.asset_conflict",
                            params={"target": ref.target},
                            technical="two assets claim the same target with different digests",
                        )
                    )
                continue
            collected[ref.target] = ref
    return [collected[target] for target in sorted(collected)]


def certificate_target(name: str) -> str:
    """Путь сертификата внутри кита: `assets/certs/<имя>.pem` (5.2.6)."""
    return f"{ASSETS_PREFIX}{CERTS_SUBDIR}{name}.pem"


def _with_certificate_assets(
    base: list[AssetRef], certificates: list[CertificateSource]
) -> list[AssetRef]:
    """Добавляет к ассетам сертификаты — файловые ассеты из библиотеки (CH-26).

    Сертификат — ассет с источником `file:certs/<имя>.pem` относительно корня
    библиотеки: Dockerfile делает COPY на его цель, поэтому цель должна быть
    объявлена в `render.json` и размещена шагом загрузки как остальные ассеты.
    Конфликт целей по хешу — та же ошибка, что у ассетов рецептов.
    """
    merged: dict[str, AssetRef] = {ref.target: ref for ref in base}
    for certificate in certificates:
        ref = AssetRef(
            url=f"file:{CERTS_SUBDIR}{certificate.name}.pem",
            digest=certificate.sha256,
            algorithm="sha256",
            target=certificate_target(certificate.name),
        )
        known = merged.get(ref.target)
        if known is not None and (known.digest != ref.digest or known.algorithm != ref.algorithm):
            raise CodeError(
                ErrorBody(
                    code="render.asset_conflict",
                    params={"target": ref.target},
                    technical="a recipe asset claims the certificate target with another digest",
                )
            )
        merged[ref.target] = ref
    return [merged[target] for target in sorted(merged)]


def _sorted_hosts(hosts: list[str]) -> list[str]:
    """Хосты сетевой политики: сортировка и дедупликация (10.8, п.2)."""
    return sorted(dict.fromkeys(hosts))


def _env_lines(env: dict[str, str]) -> list[str]:
    """Строки ENV; ключи сортированы (10.8, п.2)."""
    return [f'ENV {key}="{value}"' for key, value in sorted(env.items())]


def _yaml() -> YAML:
    """Dumper kit.yaml: фиксированные настройки — вывод детерминирован.

    Отступы как в образце кита: тире пункта списка под ключом (offset=2);
    вложенные отображения корректны только при sequence > mapping.
    """
    emitter = YAML()
    emitter.default_flow_style = False
    emitter.allow_unicode = True
    emitter.width = 120
    emitter.indent(mapping=2, sequence=4, offset=2)
    return emitter


def _flow(values: list[str]) -> CommentedSeq:
    """Плоский список строк потоком — `allow: [a, b]`, как в образце кита."""
    sequence = CommentedSeq(values)
    sequence.fa.set_flow_style()
    return sequence


def _dump_yaml(data: dict[str, Any]) -> str:
    buffer = io.StringIO()
    _yaml().dump(data, buffer)
    return buffer.getvalue()


def _kit_yaml(
    name: str, image: Image, layers: list[_Layer], allow: list[str], deny: list[str]
) -> str:
    """Дескриптор кита v3: образец `sbx-opencode/kit/kit.yaml`, spec sandbox-kit v3."""
    description = f"Generated by sbx-studio from image '{name}' v{image.version}: {image.title}.\n"
    provides = [layer.provides for layer in layers if layer.provides]

    runtime: dict[str, Any] = {"allow": _flow(allow)}
    if deny:
        runtime["deny"] = _flow(deny)
    descriptor: dict[str, Any] = {
        "schemaVersion": "3",
        "displayName": image.title,
        "description": FoldedScalarString(description),
        "kind": "workload",
        "version": image.version,
    }
    if provides:
        descriptor["provides"] = _flow(provides)
    capabilities: list[dict[str, Any]] = [
        {"type": _CAP_SBX},
        {"type": _CAP_NETWORK_POLICY, "config": {"runtime": runtime}},
    ]
    # Тома образа — каждому свой запрос capability в порядке образа (kit spec v3).
    capabilities += [
        {"type": _CAP_VOLUME, "config": _volume_capability_config(volume)}
        for volume in image.volumes
    ]
    descriptor["capabilities"] = capabilities
    text = _dump_yaml(descriptor)
    return f"{KIT_SYNTAX_LINE}\n{text}"


def _volume_capability_config(volume: ImageVolume) -> dict[str, Any]:
    """Config capability тома: пустые необязательные поля опускаются, tmpfs — только истина."""
    config: dict[str, Any] = {"path": volume.path}
    if volume.size:
        config["size"] = volume.size
    if volume.mode:
        config["mode"] = volume.mode
    if volume.tmpfs:
        config["tmpfs"] = True
    return config


def _dockerfile(
    name: str,
    image: Image,
    layers: list[_Layer],
    certificates: list[CertificateSource],
    with_config: bool,
) -> str:
    """Dockerfile: база, слои рецептов, сертификаты, переменные образа, конфигурация агента.

    Переменные слоя рецепта (`env`) встают строками ENV до строк этого же
    слоя: так они действуют и на шагах сборки слоя (проверки `RUN`), и дальше
    на этапах выполнения. В конце остаются только переменные образа — они
    перекрывают переменные рецептов (CH-26: без этого `dotnet --version`
    падал на сборке, хотя переменная была объявлена в рецепте).
    """
    agent = layers[0]
    lines: list[str] = [
        f"# Generated by sbx-studio render for image {name} v{image.version}; do not edit by hand.",
        "# Assets are downloaded on the host before build; the kit build needs no network.",
        "",
        agent.base_from or "",
        *_env_lines(agent.env),
        *agent.dockerfile,
    ]
    user = agent.final_user

    for layer in layers[1:]:
        if not layer.dockerfile and not layer.env:
            continue
        lines += [
            "",
            f"# --- tool: {layer.record_id} ---",
            *_env_lines(layer.env),
            *layer.dockerfile,
        ]

    if certificates:
        lines += ["", "# --- certificates ---"]
        if user != "root":
            lines.append("USER root")
            user = "root"
        lines += [
            # Имя файла — с расширением .crt: update-ca-certificates читает в этом
            # каталоге только *.crt, файл .pem в хранилище доверия не попадал.
            f"COPY {certificate_target(cert.name)} /usr/local/share/ca-certificates/{cert.name}.crt"
            for cert in certificates
        ]
        lines.append("RUN update-ca-certificates")

    if image.env:
        lines += ["", "# --- environment ---", *_env_lines(image.env)]

    placement = _AGENT_CONFIGS.get(image.agent.kind)
    if placement is not None and with_config:
        lines += ["", "# --- agent configuration ---", "USER agent"]
        user = "agent"
        lines.append(f"COPY --chown=agent:agent {placement.kit_path} {placement.image_path}")

    if user != "agent":
        lines += ["", "USER agent"]
    else:
        lines += ["", "USER agent"]
    return "\n".join(lines) + "\n"


def _checks(
    name: str,
    image: Image,
    layers: list[_Layer],
    groups: list[GroupSource],
    certificates: list[CertificateSource],
) -> str:
    """Сценарий проверок: строки `check-result` разбирает ядро (4.5.4, шаг 5)."""
    header = "\n".join(
        [
            "#!/bin/sh",
            f"# Generated by sbx-studio render for image {name} v{image.version}.",
            '# Result lines: "check-result <id> <pass|fail|skip> <detail>".',
            "# Executed in the built sandbox; the core parses them line by line.",
            "set -u",
            'check-result() { printf \'check-result %s %s %s\\n\' "$1" "$2" "$3"; }',
            'run-check() { id="$1"; expect="$2"; shift 2;'
            ' if out="$("$@" 2>&1)" && printf \'%s\\n\' "$out" | grep -Eq -- "$expect"; then'
            ' check-result "$id" pass "$out"; else check-result "$id" fail "$out"; fi; }',
        ]
    )
    parts = [header]
    agent_checks = layers[0].checks
    if agent_checks:
        parts.append("# --- agent ---\n" + "\n".join(agent_checks))
    for layer in layers[1:]:
        if layer.checks:
            parts.append(f"# --- tool: {layer.record_id} ---\n" + "\n".join(layer.checks))
    if certificates:
        # Проверка доверия — через системный пакет после update-ca-certificates:
        # что файл разбирается, недостаточно (файл .pem разбирался, но не доверялся).
        cert_lines = [
            'if out="$(openssl verify -CAfile /etc/ssl/certs/ca-certificates.crt '
            f'/usr/local/share/ca-certificates/{cert.name}.crt 2>&1)"; then'
            f' check-result cert.{cert.name} pass "$out"; else'
            f' check-result cert.{cert.name} fail "$out"; fi'
            for cert in certificates
        ]
        parts.append("# --- certificates ---\n" + "\n".join(cert_lines))
    group_lines: list[str] = []
    for group in groups:
        probe = group.model.probe
        if not probe:
            group_lines.append(f'check-result group.{group.name} skip "no probe"')
            continue
        group_lines.append(
            f'if curl -fsS --max-time 10 -o /dev/null "{probe}" >/dev/null 2>&1; then'
            f' check-result group.{group.name} pass "probe ok"; else'
            f' check-result group.{group.name} fail "probe failed"; fi'
        )
    if group_lines:
        parts.append("# --- network groups ---\n" + "\n".join(group_lines))
    parts.append(
        "# --- default deny ---\n"
        'if curl -fsS --max-time 5 -o /dev/null "https://default-deny.sbxstudio.invalid"'
        " >/dev/null 2>&1; then"
        ' check-result network.default-deny fail "host unexpectedly reachable"; else'
        ' check-result network.default-deny pass "blocked"; fi'
    )
    return "\n\n".join(parts) + "\n"


def _instructions(name: str, image: Image, layers: list[_Layer]) -> str:
    """Инструкции агента: абзацы рецептов плюс дополнение образа (FR-IMG-07)."""
    parts = ["# Agent instructions", "", f"<!-- image {name} v{image.version} -->", ""]
    agent = layers[0]
    if agent.paragraph:
        parts += ["## Agent", "", agent.paragraph, ""]
    tool_paragraphs = [
        (layer.record_id, layer.paragraph) for layer in layers[1:] if layer.paragraph
    ]
    if tool_paragraphs:
        parts += ["## Tools", ""]
        for record_id, paragraph in tool_paragraphs:
            parts += [f"### {record_id}", "", paragraph, ""]
    if image.instructions:
        parts += ["## Image", "", image.instructions.rstrip("\n"), ""]
    return "\n".join(parts)


def opencode_config(provider: ProviderSource) -> str:
    """Конфигурация агента OpenCode из провайдера (5.2.3): адрес, ключ-заглушка, модели."""
    model = provider.model
    options = model.agent.opencode if model.agent else None
    entry: dict[str, Any] = {"name": (options.name if options and options.name else model.title)}
    if options and options.npm:
        entry["npm"] = options.npm
    connection: dict[str, Any] = {"baseURL": model.endpoint}
    secret = model.auth.secret
    if secret and secret.env:
        connection["apiKey"] = "{env:" + secret.env + "}"
    entry["options"] = connection
    models: dict[str, Any] = {}
    for item in model.models:
        limits = {
            key: value
            for key, value in (("context", item.context), ("output", item.output))
            if value is not None
        }
        models[item.id] = {"limit": limits} if limits else {}
    if models:
        entry["models"] = models
    data: dict[str, Any] = {"provider": {provider.name: entry}}
    if model.default_model:
        data["model"] = model.default_model
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"
