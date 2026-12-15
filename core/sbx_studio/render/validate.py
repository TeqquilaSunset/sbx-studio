"""Собственная проверка кита перед сборкой (FR-IMG-08).

`sbx kit validate` для каталога v3 не применяется — команда запускает сборку и
не завершается (CH-25, зафиксировано в 10.8). Проверка рендера — своя: дескриптор
(схема), рецепты, полнота файлов, согласованность ассетов и ссылок Dockerfile.
"""

from __future__ import annotations

from typing import Any

from sbx_studio.render.render import (
    KIT_CHECKS_NAME,
    KIT_DESCRIPTOR_NAME,
    KIT_DOCKERFILE_NAME,
    KIT_INSTRUCTIONS_NAME,
    RenderResult,
)
from sbx_studio.shared.problems import Issue

_REQUIRED_FILES = (KIT_DESCRIPTOR_NAME, KIT_DOCKERFILE_NAME, KIT_CHECKS_NAME, KIT_INSTRUCTIONS_NAME)


def validate_kit(result: RenderResult) -> list[Issue]:
    """Проверить результат рендера; каждая проблема — Issue с кодом render.kit.*."""
    issues: list[Issue] = []
    for path in _REQUIRED_FILES:
        if path not in result.files:
            issues.append(Issue(file=path, code="render.kit.missing_file", params={"path": path}))
    if KIT_DESCRIPTOR_NAME in result.files:
        issues += _validate_descriptor(result.files[KIT_DESCRIPTOR_NAME])
    if KIT_CHECKS_NAME in result.files:
        issues += _validate_checks(result.files[KIT_CHECKS_NAME])
    if KIT_DOCKERFILE_NAME in result.files:
        issues += _validate_dockerfile(result.files[KIT_DOCKERFILE_NAME], result)
    issues += _validate_assets(result)
    return issues


def _validate_descriptor(text: str) -> list[Issue]:
    """Схема дескриптора: разбор YAML, версия, вид, сетевая политика."""
    from ruamel.yaml import YAML
    from ruamel.yaml.error import YAMLError

    try:
        data: Any = YAML(typ="safe").load(text)
    except YAMLError as error:
        return [
            Issue(
                file=KIT_DESCRIPTOR_NAME,
                code="render.kit.descriptor_unparseable",
                params={"reason": str(error)[:200]},
            )
        ]
    if not isinstance(data, dict):
        return [Issue(file=KIT_DESCRIPTOR_NAME, code="render.kit.descriptor_not_mapping")]
    issues: list[Issue] = []
    if data.get("schemaVersion") != "3":
        issues.append(
            Issue(
                file=KIT_DESCRIPTOR_NAME,
                key="schemaVersion",
                code="render.kit.descriptor_schema_version",
                params={"expected": "3", "actual": str(data.get("schemaVersion"))},
            )
        )
    if data.get("kind") != "workload":
        issues.append(
            Issue(
                file=KIT_DESCRIPTOR_NAME,
                key="kind",
                code="render.kit.descriptor_kind",
                params={"expected": "workload", "actual": str(data.get("kind"))},
            )
        )
    capabilities = data.get("capabilities") or []
    if not any(cap.get("type") == "com.docker.sandbox/network-policy@1" for cap in capabilities):
        issues.append(
            Issue(
                file=KIT_DESCRIPTOR_NAME,
                key="capabilities",
                code="render.kit.descriptor_no_network_policy",
            )
        )
    return issues


def _validate_checks(text: str) -> list[Issue]:
    """Сценарий проверок обязан печатать строки `check-result` (4.5.4, шаг 5)."""
    if "check-result" not in text:
        return [
            Issue(
                file=KIT_CHECKS_NAME,
                code="render.kit.checks_no_results",
            )
        ]
    return []


def _validate_dockerfile(text: str, result: RenderResult) -> list[Issue]:
    """Слои: FROM, ссылки COPY только на объявленные ассеты и файлы кита."""
    issues: list[Issue] = []
    if not any(line.startswith("FROM ") for line in text.splitlines()):
        issues.append(Issue(file=KIT_DOCKERFILE_NAME, code="render.kit.dockerfile_no_from"))
    declared = {asset.target for asset in result.assets} | set(result.files)
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped.startswith("COPY "):
            continue
        # Первый аргумент после флагов (--chown=..., --from=...) — источник.
        tokens = stripped.split()[1:]
        source = next((token for token in tokens if not token.startswith("--")), "")
        if source and source not in declared:
            issues.append(
                Issue(
                    file=KIT_DOCKERFILE_NAME,
                    code="render.kit.dockerfile_unknown_copy_source",
                    params={"source": source},
                )
            )
    return issues


def _validate_assets(result: RenderResult) -> list[Issue]:
    """Ассеты: уникальные цели, заполненные адрес и хеш, путь внутри assets/."""
    issues: list[Issue] = []
    seen: set[str] = set()
    for asset in result.assets:
        if asset.target in seen:
            issues.append(
                Issue(
                    file=asset.target,
                    code="render.kit.asset_target_duplicate",
                    params={"target": asset.target},
                )
            )
        seen.add(asset.target)
        if not asset.url or not asset.digest:
            issues.append(
                Issue(
                    file=asset.target,
                    code="render.kit.asset_incomplete",
                    params={"target": asset.target},
                )
            )
        if not asset.target.startswith("assets/"):
            issues.append(
                Issue(
                    file=asset.target,
                    code="render.kit.asset_target_prefix",
                    params={"target": asset.target, "expected_prefix": "assets/"},
                )
            )
    return issues
