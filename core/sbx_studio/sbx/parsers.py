"""Терпимые парсеры ответов CLI (NFR-REL-05).

Неизвестные поля пропускаются, отсутствующим даются значения по умолчанию,
поля неверного типа читаются как отсутствующие. Если ответ разобрать нельзя,
сырой фрагмент сохраняется и поднимается ``SbxError`` с кодом ``sbx.parse_failed``.
"""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from typing import Any

from sbx_studio.sbx.error_catalog import explain
from sbx_studio.sbx.models import (
    ClientVersion,
    CustomSecretInfo,
    DiagnoseCheck,
    DiagnoseReport,
    DiagnoseSummary,
    HostMount,
    KitBuilderStatus,
    KitValidateResult,
    PolicyCheckAnswer,
    PolicyInspectAnswer,
    PolicyLog,
    PolicyLogEntry,
    PolicyProfileRecord,
    PolicyProfiles,
    PolicyRule,
    PolicyRules,
    PortMapping,
    ProfilePolicyRecord,
    SandboxInfo,
    SandboxSummary,
    SecretInfo,
    SecretsList,
    ServerVersion,
    TemplateImage,
    VersionInfo,
    WorkspaceMount,
)
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Params

#: Сколько сырого текста попадает в тело ошибки (полностью хранится на исключении).
RAW_FRAGMENT_LIMIT = 2000

#: Код ошибки «вход в Docker не выполнен или истёк» (FR-GEN-15): CLI ответил
#: «not signed in to Docker»; интерфейс по коду показывает «Войти и продолжить».
LOGIN_REQUIRED_CODE = "login.required"
#: Подробность справочника, по которой ошибка CLI распознана как истёкший вход.
LOGIN_REQUIRED_DETAIL = "cli.docker_login_expired.cause"

FAKE_STDERR_EXIT_125 = "error: daemon unavailable (exit 125)"
FAKE_STDERR_BUILD_FAILED = "error: build failed: step 3/7 returned non-zero code"


class SbxError(CodeError):
    """Ошибка вызова или разбора ответа CLI.

    Коды: ``sbx.parse_failed`` — ответ не разобран (сырой фрагмент в параметрах);
    ``sbx.command_failed`` — CLI вернул ненулевой код выхода; ``login.required`` —
    CLI отказал «not signed in to Docker» (вход в Docker истёк или не выполнен,
    FR-GEN-15; причина и действие справочника сохраняются); ``sbx.timeout`` —
    превышен таймаут класса команды; ``sbx.cancelled`` — команда отменена
    потребителем; ``sbx.start_failed`` — исполняемый файл не найден или не
    запустился; ``sbx.demo_no_record`` — в записях демо-режима нет ответа
    для этих аргументов.

    Наследует ``CodeError``: тело ошибки (с причиной и действием из справочника)
    одинаково доходит до операции и конверта ошибки API. Фрагмент вывода CLI
    ограничивается ``raw_fragment`` и кладётся в ``body.output`` для карточки.
    Полный сырой ответ — в атрибуте ``raw``, код выхода — в ``exit_code``.
    """

    def __init__(
        self,
        code: str,
        params: Params | None = None,
        technical: str = "",
        *,
        raw: str = "",
        exit_code: int | None = None,
    ) -> None:
        body = ErrorBody(
            code=code,
            params=params or {},
            technical=technical,
            output=raw_fragment(raw),
        )
        explained = explain(body, exit_code=exit_code, raw=raw)
        # «Not signed in to Docker» — не общий сбой команды, а истёкший вход
        # (FR-GEN-15): по коду интерфейс показывает «Войти и продолжить».
        if explained.code == "sbx.command_failed" and any(
            detail.code == LOGIN_REQUIRED_DETAIL for detail in explained.details
        ):
            explained = explained.model_copy(update={"code": LOGIN_REQUIRED_CODE})
        super().__init__(explained)
        self.raw = raw
        self.exit_code = exit_code


def raw_fragment(raw: str) -> str:
    if len(raw) <= RAW_FRAGMENT_LIMIT:
        return raw
    return raw[:RAW_FRAGMENT_LIMIT] + "…"


def combine_fragments(*parts: str) -> str:
    """Собирает сырой фрагмент ошибки из стандартного вывода и потока ошибок."""
    return "\n".join(part for part in parts if part)[:RAW_FRAGMENT_LIMIT]


# --- доступ к полям с умолчаниями ------------------------------------------


def get_str(data: Mapping[str, Any] | None, key: str, default: str = "") -> str:
    if not isinstance(data, Mapping):
        return default
    value = data.get(key)
    return value if isinstance(value, str) else default


def get_int(data: Mapping[str, Any] | None, key: str, default: int | None = None) -> int | None:
    if not isinstance(data, Mapping):
        return default
    value = data.get(key)
    if isinstance(value, bool) or not isinstance(value, int):
        return default
    return value


def get_bool(data: Mapping[str, Any] | None, key: str, default: bool = False) -> bool:
    if not isinstance(data, Mapping):
        return default
    value = data.get(key)
    return value if isinstance(value, bool) else default


def get_sequence(data: Mapping[str, Any] | None, key: str) -> list[Any]:
    if not isinstance(data, Mapping):
        return []
    value = data.get(key)
    return value if isinstance(value, list) else []


def get_mapping(data: Mapping[str, Any] | None, key: str) -> dict[str, Any]:
    if not isinstance(data, Mapping):
        return {}
    value = data.get(key)
    return value if isinstance(value, dict) else {}


def get_str_list(data: Mapping[str, Any] | None, key: str) -> list[str]:
    return [item for item in get_sequence(data, key) if isinstance(item, str)]


def expect_sequence(payload: Any, *, what: str, raw: str) -> list[Any]:
    """Верхний уровень должен быть массивом; ``null`` читается как пустой список."""
    if payload is None:
        return []
    if isinstance(payload, list):
        return payload
    raise SbxError(
        "sbx.parse_failed",
        {"expected": "array", "got": type(payload).__name__, "what": what},
        f"{what}: expected a JSON array, got {type(payload).__name__}",
        raw=raw_fragment(raw),
    )


def expect_mapping(payload: Any, *, what: str, raw: str) -> dict[str, Any]:
    """Верхний уровень должен быть объектом; ``null`` читается как пустой объект."""
    if payload is None:
        return {}
    if isinstance(payload, dict):
        return payload
    raise SbxError(
        "sbx.parse_failed",
        {"expected": "object", "got": type(payload).__name__, "what": what},
        f"{what}: expected a JSON object, got {type(payload).__name__}",
        raw=raw_fragment(raw),
    )


def parse_json(text: str, *, what: str, raw: str = "") -> Any:
    """Разбирает JSON; на неудаче — ``sbx.parse_failed`` с сырым фрагментом."""
    try:
        return json.loads(text)
    except (json.JSONDecodeError, ValueError) as exc:
        technical = f"{what}: JSON parse failed: {exc}"
        raise SbxError(
            "sbx.parse_failed",
            {"what": what, "reason": str(exc)},
            technical,
            raw=raw_fragment(raw or text),
        ) from exc


# --- разбор по командам -----------------------------------------------------


def parse_version(payload: Any, *, raw: str = "") -> VersionInfo:
    data = expect_mapping(payload, what="version", raw=raw)
    client = get_mapping(data, "client")
    server = get_mapping(data, "server")
    return VersionInfo(
        client=ClientVersion(
            version=get_str(client, "version"),
            revision=get_str(client, "revision"),
            build_id=get_str(client, "build_id"),
        ),
        server=ServerVersion(
            state=get_str(server, "state", "unknown"),
            version=get_str(server, "version"),
            revision=get_str(server, "revision"),
            build_id=get_str(server, "build_id"),
            api_version=get_str(server, "api_version"),
        ),
    )


def parse_sandboxes(payload: Any, *, raw: str = "") -> list[SandboxSummary]:
    items = expect_sequence(payload, what="ls", raw=raw)
    result: list[SandboxSummary] = []
    for item in items:
        data = item if isinstance(item, dict) else {}
        result.append(
            SandboxSummary(
                name=get_str(data, "name"),
                id=get_str(data, "id"),
                agent=get_str(data, "agent"),
                status=get_str(data, "status"),
                last_used_at=get_str(data, "last_used_at"),
                mounts=get_str_list(data, "mounts"),
                workspaces=get_str_list(data, "workspaces"),
                created_at=get_str(data, "created_at"),
                detached=get_bool(data, "detached"),
                cpus=get_int(data, "cpus"),
                memory=get_str(data, "memory") or None,
                memory_mib=get_int(data, "memory_mib"),
            )
        )
    return result


def parse_sandbox_info(payload: Any, *, raw: str = "") -> SandboxInfo:
    data = expect_mapping(payload, what="inspect", raw=raw)
    workspaces = [
        WorkspaceMount(
            dir=get_str(item, "dir"),
            target=get_str(item, "target"),
            read_only=get_bool(item, "read_only"),
        )
        for item in get_sequence(data, "additional_workspaces")
        if isinstance(item, dict)
    ]
    host_mounts = [
        HostMount(
            container_target=get_str(item, "container_target"),
            host_path=get_str(item, "host_path"),
            read_only=get_bool(item, "read_only"),
        )
        for item in get_sequence(data, "host_mounts")
        if isinstance(item, dict)
    ]
    return SandboxInfo(
        id=get_str(data, "id"),
        created_at=get_str(data, "created_at"),
        name=get_str(data, "name"),
        agent=get_str(data, "agent"),
        kits=get_str_list(data, "kits"),
        state=get_str(data, "state"),
        created_version=get_str(data, "created_version"),
        uptime=get_str(data, "uptime") or None,
        image=get_str(data, "image"),
        image_digest=get_str(data, "image_digest"),
        cpus=get_int(data, "cpus"),
        memory=get_str(data, "memory") or None,
        workspace=get_str(data, "workspace"),
        additional_workspaces=workspaces,
        network=get_str(data, "network"),
        network_policy=get_mapping(data, "network_policy"),
        proxy=get_mapping(data, "proxy"),
        detached=get_bool(data, "detached"),
        mcp_gateway=get_str(data, "mcp_gateway") or None,
        mcp_mode=get_str(data, "mcp_mode") or None,
        mcp_servers=get_str_list(data, "mcp_servers"),
        runtime_mounts=get_str_list(data, "runtime_mounts"),
        sessions=get_int(data, "sessions"),
        daemon_version=get_str(data, "daemon_version"),
        daemon_uptime=get_str(data, "daemon_uptime") or None,
        host_mounts=host_mounts,
        working_dir=get_str(data, "working_dir"),
        effective_working_dir=get_str(data, "effective_working_dir"),
    )


def parse_templates(payload: Any, *, raw: str = "") -> list[TemplateImage]:
    items = expect_sequence(payload, what="template ls", raw=raw)
    result: list[TemplateImage] = []
    for item in items:
        data = item if isinstance(item, dict) else {}
        result.append(
            TemplateImage(
                id=get_str(data, "id"),
                repository=get_str(data, "repository"),
                tag=get_str(data, "tag"),
                digest=get_str(data, "digest"),
                flavor=get_str(data, "flavor") or None,
                created_at=get_str(data, "created_at"),
                size=get_int(data, "size"),
            )
        )
    return result


def _first_str(data: Mapping[str, Any] | None, *keys: str) -> str:
    """Первое непустое строковое поле из вариантов имён (форма живьём не записана)."""
    if not isinstance(data, Mapping):
        return ""
    for key in keys:
        value = get_str(data, key)
        if value:
            return value
    return ""


def parse_policy_rule_item(item: Mapping[str, Any] | None) -> PolicyRule:
    """Одно правило из ``policy ls`` или ``policy inspect``.

    Расширенные правила (``resource_type: http``) несут метод, путь и параметры;
    имена полей живьём не записаны — читаются варианты. ``remove_command``
    приходит только в ``policy inspect``, в списке его нет.
    """
    return PolicyRule(
        id=get_str(item, "id"),
        name=get_str(item, "name"),
        policy_id=get_str(item, "policy_id"),
        scope=get_str(item, "scope"),
        applies_to=get_str(item, "applies_to"),
        resource_type=get_str(item, "resource_type"),
        decision=get_str(item, "decision"),
        resources=get_str_list(item, "resources"),
        origin=get_str(item, "origin"),
        layer=get_str(item, "layer"),
        status=get_str(item, "status"),
        editable=get_bool(item, "editable"),
        sandbox_id=get_str(item, "sandbox_id") or None,
        provenance=get_mapping(item, "provenance"),
        actions=get_str_list(item, "actions"),
        remove_command=get_str(item, "remove_command") or None,
        http_method=_first_str(item, "http_method", "method") or None,
        http_path=_first_str(item, "http_path", "path") or None,
        http_query=(
            get_str_list(item, "http_query")
            or get_str_list(item, "query")
            or get_str_list(item, "params")
        ),
    )


def parse_policy_rules(payload: Any, *, raw: str = "") -> PolicyRules:
    data = expect_mapping(payload, what="policy ls", raw=raw)
    rules = [
        parse_policy_rule_item(item)
        for item in get_sequence(data, "rules")
        if isinstance(item, dict)
    ]
    return PolicyRules(rules=rules)


def parse_policy_check(payload: Any, *, raw: str = "") -> PolicyCheckAnswer:
    """Ответ ``policy check --json``; код выхода 1 (отказ) разбирает вызывающий."""
    data = expect_mapping(payload, what="policy check", raw=raw)
    governance = get_mapping(data, "governance")
    return PolicyCheckAnswer(
        allowed=get_bool(data, "allowed"),
        action=get_str(data, "action"),
        context=get_str(data, "context"),
        deny_kind=get_str(data, "deny_kind") or None,
        governance_active=get_bool(governance, "active") if governance else None,
        method=get_str(data, "method") or None,
        reason=get_str(data, "reason"),
        resource_type=get_str(data, "resource_type"),
        resource_value=get_str(data, "resource_value"),
        rule=get_str(data, "rule") or None,
        target=get_str(data, "target"),
        type=get_str(data, "type"),
    )


def parse_policy_inspect(payload: Any, *, raw: str = "") -> PolicyInspectAnswer:
    """Ответ ``policy inspect --json``: ``{selected, policy, rules}``."""
    data = expect_mapping(payload, what="policy inspect", raw=raw)
    policy = get_mapping(data, "policy")
    rules = [
        parse_policy_rule_item(item)
        for item in get_sequence(data, "rules")
        if isinstance(item, dict)
    ]
    return PolicyInspectAnswer(
        selected=get_str(data, "selected"),
        policy_name=get_str(policy, "name"),
        policy_id=get_str(policy, "id"),
        rules=rules,
    )


def parse_policy_profiles(payload: Any, *, raw: str = "") -> PolicyProfiles:
    """Ответ ``policy profile ls --json``; форма элемента живьём не записана.

    Разбор толерантный — по нескольким возможным именам полей; непонятный
    элемент читается с пустыми полями, а не падает.
    """
    data = expect_mapping(payload, what="policy profile ls", raw=raw)
    profiles: list[PolicyProfileRecord] = []
    for item in get_sequence(data, "profiles"):
        if not isinstance(item, dict):
            continue
        policies = [
            ProfilePolicyRecord(
                name=_first_str(entry, "name", "policy", "id"),
                origin=_first_str(entry, "origin", "source"),
                layer=get_str(entry, "layer"),
                decision=get_str(entry, "decision"),
                resource_type=_first_str(entry, "resource_type", "resourceType", "type"),
            )
            for entry in get_sequence(item, "policies") or get_sequence(item, "rules")
            if isinstance(entry, dict)
        ]
        profiles.append(
            PolicyProfileRecord(
                name=_first_str(item, "name", "profile", "id"),
                selected=(
                    get_bool(item, "selected")
                    or get_bool(item, "is_selected")
                    or get_bool(item, "current")
                ),
                editable=get_bool(item, "editable"),
                policies=policies,
            )
        )
    return PolicyProfiles(
        profiles=profiles, rules_unavailable=get_bool(data, "policy_rules_unavailable")
    )


def parse_policy_log(payload: Any, *, raw: str = "") -> PolicyLog:
    data = expect_mapping(payload, what="policy log", raw=raw)

    def entries(key: str) -> list[PolicyLogEntry]:
        return [
            PolicyLogEntry(
                sandbox_id=get_str(item, "sandbox_id"),
                host=get_str(item, "host"),
                proxy_type=get_str(item, "proxy_type"),
                rule=get_str(item, "rule"),
                reason=get_str(item, "reason"),
                count=get_int(item, "count", 0) or 0,
                first_seen=get_str(item, "first_seen"),
                last_seen=get_str(item, "last_seen"),
            )
            for item in get_sequence(data, key)
            if isinstance(item, dict)
        ]

    return PolicyLog(allowed=entries("allowed"), blocked=entries("blocked"))


def parse_secrets(payload: Any, *, raw: str = "") -> SecretsList:
    data = expect_mapping(payload, what="secret ls", raw=raw)
    secrets = [
        SecretInfo(
            scope=get_str(item, "scope"),
            type=get_str(item, "type"),
            name=get_str(item, "name"),
            secret=get_str(item, "secret"),
        )
        for item in get_sequence(data, "secrets")
        if isinstance(item, dict)
    ]
    custom = [
        CustomSecretInfo(
            scope=get_str(item, "scope"),
            targets=get_str_list(item, "targets"),
            env=get_str(item, "env"),
            placeholder=get_str(item, "placeholder"),
            # CLI печатает маску значения в поле `secret` (проба 16.12.2026).
            value=get_str(item, "secret") or get_str(item, "value"),
            header_binding=get_str(item, "header_binding") or None,
        )
        for item in get_sequence(data, "custom_secrets")
        if isinstance(item, dict)
    ]
    return SecretsList(
        secrets=secrets,
        custom_secrets=custom,
        shadowed_services=get_str_list(data, "shadowed_services"),
        env_only_count=get_int(data, "env_only_count", 0) or 0,
    )


def parse_diagnose(payload: Any, *, raw: str = "") -> DiagnoseReport:
    data = expect_mapping(payload, what="diagnose", raw=raw)
    checks = [
        DiagnoseCheck(
            id=get_str(item, "id"),
            name=get_str(item, "name"),
            status=get_str(item, "status"),
            message=get_str(item, "message"),
            detail=get_str(item, "detail"),
            hint=get_str(item, "hint"),
        )
        for item in get_sequence(data, "checks")
        if isinstance(item, dict)
    ]
    return DiagnoseReport(
        version=get_str(data, "version"),
        checks=checks,
        summary=_diagnose_summary(get_mapping(data, "summary")),
    )


def _diagnose_summary(summary: dict[str, Any]) -> DiagnoseSummary:
    """Сводка диагностики: ключ CLI — ``pass``; неверный тип читается как ноль."""
    return DiagnoseSummary.model_validate(
        {
            "pass": get_int(summary, "pass", 0) or 0,
            "warn": get_int(summary, "warn", 0) or 0,
            "fail": get_int(summary, "fail", 0) or 0,
            "skip": get_int(summary, "skip", 0) or 0,
        }
    )


def parse_ports(payload: Any, *, raw: str = "") -> list[PortMapping]:
    items = expect_sequence(payload, what="port ls", raw=raw)
    result: list[PortMapping] = []
    for item in items:
        data = item if isinstance(item, dict) else {}
        result.append(
            PortMapping(
                host_ip=get_str(data, "host_ip"),
                host_port=get_int(data, "host_port", 0) or 0,
                sandbox_port=get_int(data, "sandbox_port", 0) or 0,
                protocol=get_str(data, "protocol"),
                inactive=get_bool(data, "inactive"),
            )
        )
    return result


def parse_kit_builder_status(text: str) -> KitBuilderStatus:
    """Разбирает текст статуса сборщика; при неузнаваемых строках возвращает сырой текст."""
    status = KitBuilderStatus(raw=text)
    for line in text.splitlines():
        label, separator, value = line.strip().partition(":")
        if not separator:
            continue
        value = value.strip()
        if label == "Builder":
            name, _, state = value.partition("(")
            status.builder_name = name.strip() or None
            status.state = state.rstrip(")").strip() or None
        elif label == "Created":
            status.created_age = value or None
        elif label == "Build cache":
            status.build_cache = value or None
        elif label == "Builder kit":
            status.builder_kit = value or None
        elif label == "Kit registry":
            status.kit_registry = value or None
            # Точное слово после разделителя: «unreachable» не должен дать True.
            tail = value.replace("—", "-").rsplit("-", 1)[-1].strip()
            status.registry_reachable = tail == "reachable"
    return status


def parse_kit_validate(
    text: str, *, exit_code: int | None, cancelled: bool = False
) -> KitValidateResult:
    """Итог ``kit validate``: вердикт по коду выхода, текст целиком.

    Отменённый вызов не даёт вердикта «не пройдено» — только пометку ``cancelled``.
    """
    return KitValidateResult(raw=text, passed=exit_code == 0 and not cancelled, cancelled=cancelled)


def filter_service_templates(templates: Sequence[TemplateImage]) -> list[TemplateImage]:
    """Убирает служебные образы сборщика из списка шаблонов (7.3)."""
    service_prefixes = ("sandbox-kit-assembled", "sbx-kit-src")
    return [t for t in templates if not any(t.repository.endswith(p) for p in service_prefixes)]
