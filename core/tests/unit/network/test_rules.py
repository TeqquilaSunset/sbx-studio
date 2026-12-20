"""Правила песочницы: источник, изменяемость, чужие правила не попадают."""

from __future__ import annotations

from sbx_studio.network.rules import (
    conflicting_rules,
    denied_resources,
    granted_resources,
    rule_applied,
    sandbox_rule_records,
    sandbox_rules,
)
from sbx_studio.sbx.models import PolicyRule, PolicyRules


def rule(
    rule_id: str,
    *,
    decision: str = "allow",
    resources: list[str] | None = None,
    sandbox_id: str | None = "dotnet10",
    resource_type: str = "network",
    editable: bool = True,
    created_via: str = "added",
) -> PolicyRule:
    return PolicyRule(
        id=rule_id,
        resource_type=resource_type,
        decision=decision,
        resources=resources or ["example.com:443"],
        editable=editable,
        sandbox_id=sandbox_id,
        provenance={"created_via": created_via},
    )


def test_sources_and_immutability() -> None:
    policy = PolicyRules(
        rules=[
            rule("local-1", resources=["a.example:443"]),
            rule(
                "kit-1",
                resources=["**"],
                editable=False,
                created_via="provisioned",
            ),
            rule("approval-1", resources=["b.example:443"], created_via="approval"),
            rule("other-sandbox", sandbox_id="other"),
            rule(
                "other-type",
                sandbox_id="dotnet10",
                resource_type="filesystem:read",
            ),
            rule("global", sandbox_id=None),
        ]
    )

    views = sandbox_rules(policy, "dotnet10")

    assert [view.id for view in views] == ["local-1", "kit-1", "approval-1"]
    by_id = {view.id: view for view in views}
    assert by_id["local-1"].source == "local"
    assert by_id["local-1"].editable is True
    assert by_id["local-1"].note is None
    assert by_id["kit-1"].source == "kit"
    assert by_id["kit-1"].editable is False
    assert by_id["kit-1"].note is not None
    assert by_id["kit-1"].note.code == "network.rule_immutable"
    assert by_id["approval-1"].source == "approval"
    assert by_id["approval-1"].note is None


def test_matches_sandbox_by_id_too() -> None:
    policy = PolicyRules(rules=[rule("by-id", sandbox_id="sbx-uuid-1")])
    assert [view.id for view in sandbox_rules(policy, "dotnet10", sandbox_id="sbx-uuid-1")] == [
        "by-id"
    ]
    assert [view.id for view in sandbox_rules(policy, "sbx-uuid-1")] == ["by-id"]


def test_conflicts_opposite_decision_only() -> None:
    policy = PolicyRules(
        rules=[
            rule("allow-a", decision="allow", resources=["a.example:443"]),
            rule("deny-b", decision="deny", resources=["b.example:443"]),
            rule("deny-other", decision="deny", resources=["c.example:443"], sandbox_id="x"),
        ]
    )
    conflicts = conflicting_rules(policy, "dotnet10", "deny", ["a.example:443"])
    assert [item.id for item in conflicts] == ["allow-a"]
    assert conflicting_rules(policy, "dotnet10", "allow", ["b.example:443"])[0].id == "deny-b"
    assert conflicting_rules(policy, "dotnet10", "allow", ["a.example:443"]) == []
    assert conflicting_rules(policy, "dotnet10", "deny", ["fresh.example"]) == []


def test_rule_applied_checks_decision_and_resources() -> None:
    policy = PolicyRules(rules=[rule("new", decision="allow", resources=["a", "b"])])
    assert rule_applied(policy, "dotnet10", "allow", ["a"]) is True
    assert rule_applied(policy, "dotnet10", "allow", ["a", "b"]) is True
    assert rule_applied(policy, "dotnet10", "allow", ["a", "c"]) is False
    assert rule_applied(policy, "dotnet10", "deny", ["a"]) is False


def test_rule_applied_collects_resources_across_rules() -> None:
    """CLI заводит отдельное правило на каждый ресурс одной команды (проба 16.12.2026)."""
    policy = PolicyRules(
        rules=[
            rule("first", decision="allow", resources=["a.example:443"]),
            rule("second", decision="allow", resources=["b.example:443"]),
        ]
    )
    both = ["a.example:443", "b.example:443"]
    assert rule_applied(policy, "dotnet10", "allow", both) is True
    assert rule_applied(policy, "dotnet10", "allow", ["b.example:443"]) is True
    assert rule_applied(policy, "dotnet10", "deny", both) is False
    assert rule_applied(policy, "dotnet10", "allow", ["a.example:443", "c.example:443"]) is False


def test_granted_resources_counts_local_and_global_allow() -> None:
    """Повторно не выдаются ни уже разрешённые песочнице, ни покрытые глобальным allow."""
    policy = PolicyRules(
        rules=[
            rule("local-a", resources=["a.example:443"]),
            rule("global-all", sandbox_id=None, resources=["b.example:443"]),
            rule("default-deny", decision="deny", sandbox_id=None, resources=["**"]),
            rule("fs", decision="allow", sandbox_id=None, resource_type="filesystem:read"),
        ]
    )
    hosts = ["a.example:443", "b.example:443", "c.example:443"]
    assert granted_resources(policy, "dotnet10", hosts) == {
        "a.example:443",
        "b.example:443",
    }
    assert granted_resources(policy, "other", hosts) == {"b.example:443"}


def test_granted_resources_wildcard_global_allow_covers_everything() -> None:
    policy = PolicyRules(rules=[rule("global-all", sandbox_id=None, resources=["**"])])
    assert granted_resources(policy, "any", ["a.example:443", "b.example"]) == {
        "a.example:443",
        "b.example",
    }


def test_denied_resources_only_local_deny_of_the_sandbox() -> None:
    policy = PolicyRules(
        rules=[
            rule("deny-a", decision="deny", resources=["a.example:443"]),
            rule("deny-other", decision="deny", resources=["b.example:443"], sandbox_id="other"),
            rule("global-deny", decision="deny", sandbox_id=None, resources=["**"]),
            rule("allow-c", decision="allow", resources=["c.example:443"]),
        ]
    )
    hosts = ["a.example:443", "b.example:443", "c.example:443"]
    assert denied_resources(policy, "dotnet10", hosts) == {"a.example:443"}
    assert denied_resources(policy, "other", hosts) == {"b.example:443"}


def http_rule(
    rule_id: str,
    *,
    decision: str = "allow",
    sandbox_id: str | None = "dotnet10",
    editable: bool = True,
    created_via: str = "added",
) -> PolicyRule:
    return PolicyRule(
        id=rule_id,
        resource_type="http",
        decision=decision,
        resources=["api.example.com"],
        editable=editable,
        sandbox_id=sandbox_id,
        provenance={"created_via": created_via},
        http_method="GET",
        http_path="/v1/models",
        http_query=["limit=10"],
    )


def test_http_rules_listed_with_details() -> None:
    """Расширенные http-правила видны в списке с методом, путём и параметрами (FR-NET-12)."""
    policy = PolicyRules(
        rules=[
            rule("net-1", resources=["a.example:443"]),
            http_rule("http-1"),
            http_rule("http-kit", editable=False, created_via="provisioned"),
        ]
    )
    views = sandbox_rules(policy, "dotnet10")
    assert [view.id for view in views] == ["net-1", "http-1", "http-kit"]
    by_id = {view.id: view for view in views}
    network_view = by_id["net-1"]
    assert network_view.resource_type == "network"
    assert network_view.http_method is None
    assert network_view.http_path is None
    assert network_view.http_query == []
    http_view = by_id["http-1"]
    assert http_view.resource_type == "http"
    assert http_view.http_method == "GET"
    assert http_view.http_path == "/v1/models"
    assert http_view.http_query == ["limit=10"]
    assert http_view.source == "local"
    assert http_view.editable is True
    immutable = by_id["http-kit"]
    assert immutable.source == "kit"
    assert immutable.editable is False
    assert immutable.note is not None and immutable.note.code == "network.rule_immutable"


def test_http_rule_is_a_removal_target() -> None:
    """http-правило находится операцией удаления по идентификатору (FR-NET-12)."""
    policy = PolicyRules(rules=[http_rule("http-1"), rule("net-1")])
    records = sandbox_rule_records(policy, "dotnet10")
    assert [item.id for item in records] == ["http-1", "net-1"]


def test_http_rule_is_not_a_network_conflict() -> None:
    """Конфликт и сверка применения сетевых команд считаются по сетевым правилам."""
    policy = PolicyRules(
        rules=[
            http_rule("http-deny", decision="deny"),
            http_rule("http-allow"),
        ]
    )
    # http-запрет тех же хостов не мешает сетевому allow: тип ресурса другой.
    assert conflicting_rules(policy, "dotnet10", "allow", ["api.example.com"]) == []
    # http-allow не засчитывается как применённый сетевой ресурс.
    assert rule_applied(policy, "dotnet10", "allow", ["api.example.com"]) is False
    assert granted_resources(policy, "dotnet10", ["api.example.com"]) == set()
