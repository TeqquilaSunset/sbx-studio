"""Правила сети одной песочницы: источник, изменяемость, конфликт решений (FR-NET-04).

``sbx policy ls --json`` флага ``--sandbox`` не имеет: локальные правила
песочницы узнаются по полю ``sandbox_id`` (имя или идентификатор песочницы).
Источник: ``kit`` — правило пришло с китом (``provenance.created_via =
provisioned``), ``local`` — добавлено (``added``), ``approval`` — из
разрешения. Неизменяемое правило помечается кодом ``network.rule_immutable``.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Literal

from sbx_studio.sbx.models import PolicyRule, PolicyRules
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.text import Localized

RuleSource = Literal["kit", "local", "approval"]
IMMUTABLE_NOTE_CODE = "network.rule_immutable"


class RuleView(CamelModel):
    """Строка таблицы правил песочницы: решение, ресурсы, источник, действия."""

    id: str
    decision: str
    resources: list[str]
    source: RuleSource
    editable: bool
    note: Localized | None = None


def rule_source(rule: PolicyRule) -> RuleSource:
    """Источник правила по ``provenance.created_via`` (неизвестное — локальное)."""
    created_via = rule.provenance.get("created_via")
    if created_via == "provisioned":
        return "kit"
    if created_via == "approval":
        return "approval"
    return "local"


def sandbox_rule_records(
    rules: PolicyRules | Sequence[PolicyRule],
    sandbox: str,
    *,
    sandbox_id: str | None = None,
) -> list[PolicyRule]:
    """Сетевые правила, привязанные к песочнице (по имени или идентификатору)."""
    items = rules.rules if isinstance(rules, PolicyRules) else list(rules)
    identifiers = {sandbox}
    if sandbox_id:
        identifiers.add(sandbox_id)
    return [
        rule for rule in items if rule.resource_type == "network" and rule.sandbox_id in identifiers
    ]


def sandbox_rules(
    rules: PolicyRules | Sequence[PolicyRule],
    sandbox: str,
    *,
    sandbox_id: str | None = None,
) -> list[RuleView]:
    """Локальные правила сети песочницы с источником и признаком изменяемости."""
    views: list[RuleView] = []
    for rule in sandbox_rule_records(rules, sandbox, sandbox_id=sandbox_id):
        editable = bool(rule.editable)
        views.append(
            RuleView(
                id=rule.id,
                decision=rule.decision,
                resources=list(rule.resources),
                source=rule_source(rule),
                editable=editable,
                note=None if editable else Localized(code=IMMUTABLE_NOTE_CODE),
            )
        )
    return views


def conflicting_rules(
    rules: PolicyRules | Sequence[PolicyRule],
    sandbox: str,
    decision: str,
    resources: Sequence[str],
    *,
    sandbox_id: str | None = None,
) -> list[PolicyRule]:
    """Правила песочницы с противоположным решением на те же ресурсы.

    CLI отклоняет правило, если в той же области уже есть противоположное
    решение для того же ресурса: сначала нужно удалить существующее правило.
    """
    wanted = set(resources)
    opposite = "deny" if decision == "allow" else "allow"
    return [
        rule
        for rule in sandbox_rule_records(rules, sandbox, sandbox_id=sandbox_id)
        if rule.decision == opposite and wanted.intersection(rule.resources)
    ]


def rule_applied(
    rules: PolicyRules | Sequence[PolicyRule],
    sandbox: str,
    decision: str,
    resources: Sequence[str],
    *,
    sandbox_id: str | None = None,
) -> bool:
    """Есть ли после команды правило песочницы с нужным решением и ресурсами.

    CLI заводит отдельное правило на каждый ресурс одной команды (проверено
    настоящей пробой 16.12.2026), поэтому ресурсы собираются по всем правилам
    нужного решения, а не ищутся в одном правиле.
    """
    wanted = set(resources)
    covered: set[str] = set()
    for rule in sandbox_rule_records(rules, sandbox, sandbox_id=sandbox_id):
        if rule.decision == decision:
            covered.update(rule.resources)
    return wanted.issubset(covered)


def granted_resources(
    rules: PolicyRules | Sequence[PolicyRule],
    sandbox: str,
    resources: Sequence[str],
    *,
    sandbox_id: str | None = None,
) -> set[str]:
    """Ресурсы из списка, которые песочнице уже разрешены.

    Считаются её локальные правила ``allow`` и глобальный ``allow`` сети
    (``**`` либо сам ресурс): повторно выдавать их командой не нужно.
    """
    wanted = set(resources)
    covered: set[str] = set()
    for rule in sandbox_rule_records(rules, sandbox, sandbox_id=sandbox_id):
        if rule.decision == "allow":
            covered.update(rule.resources)
    items = rules.rules if isinstance(rules, PolicyRules) else list(rules)
    for rule in items:
        if rule.resource_type != "network" or rule.sandbox_id or rule.decision != "allow":
            continue
        if "**" in rule.resources:
            covered.update(wanted)
        else:
            covered.update(rule.resources)
    return wanted & covered


def denied_resources(
    rules: PolicyRules | Sequence[PolicyRule],
    sandbox: str,
    resources: Sequence[str],
    *,
    sandbox_id: str | None = None,
) -> set[str]:
    """Ресурсы из списка, запрещённые песочнице её локальными правилами ``deny``.

    CLI отклоняет ``allow`` напротив такого правила; решение пользователя
    запуск профиля не отменяет - ресурс остаётся запрещённым.
    """
    denied: set[str] = set()
    for rule in conflicting_rules(rules, sandbox, "allow", resources, sandbox_id=sandbox_id):
        denied.update(rule.resources)
    return set(resources) & denied


__all__ = [
    "IMMUTABLE_NOTE_CODE",
    "RuleSource",
    "RuleView",
    "conflicting_rules",
    "denied_resources",
    "granted_resources",
    "rule_applied",
    "rule_source",
    "sandbox_rule_records",
    "sandbox_rules",
]
