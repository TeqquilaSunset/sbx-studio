"""Операции правил песочницы: успех, конфликт, не применилось, удаление."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Sequence
from pathlib import Path
from typing import cast

from sbx_studio.events.bus import EventBus
from sbx_studio.network.operations import PolicyRuleService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import PolicyRule, PolicyRules
from sbx_studio.shared.scrubber import SecretScrubber


class StubClient:
    """Подменённый клиент: хранит правила в памяти и пишет журнал вызовов."""

    def __init__(self, rules: list[PolicyRule] | None = None, *, apply: bool = True) -> None:
        self.rules = list(rules or [])
        self.apply = apply
        self.calls: list[tuple[object, ...]] = []
        self.cancelled = 0

    def policy_list(self, *, on_output: object = None) -> PolicyRules:
        self.calls.append(("ls",))
        return PolicyRules(rules=[rule.model_copy(deep=True) for rule in self.rules])

    def policy_allow(
        self,
        resources: Sequence[str],
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str:
        del protocol
        self.calls.append(("allow", list(resources), sandbox))
        if self.apply:
            self.rules.append(
                PolicyRule(
                    id=f"new-{len(self.rules)}",
                    resource_type="network",
                    decision="allow",
                    resources=list(resources),
                    editable=True,
                    sandbox_id=sandbox,
                    provenance={"created_via": "added"},
                )
            )
        return "Added network allow rule new rule"

    def policy_deny(
        self,
        resources: Sequence[str],
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str:
        del protocol
        self.calls.append(("deny", list(resources), sandbox))
        if self.apply:
            self.rules.append(
                PolicyRule(
                    id=f"new-{len(self.rules)}",
                    resource_type="network",
                    decision="deny",
                    resources=list(resources),
                    editable=True,
                    sandbox_id=sandbox,
                    provenance={"created_via": "added"},
                )
            )
        return "Added network deny rule new rule"

    def policy_remove(
        self,
        *,
        rule_id: str | None = None,
        resource: str | None = None,
        sandbox: str | None = None,
    ) -> str:
        self.calls.append(("rm", rule_id, sandbox))
        del resource
        if rule_id:
            self.rules = [rule for rule in self.rules if rule.id != rule_id]
        return f"Removed rule {rule_id}"

    def cancel_active(self) -> int:
        self.cancelled += 1
        return 0


def _engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=0.2,
    )


def _service(tmp_path: Path, client: StubClient) -> tuple[PolicyRuleService, OperationEngine]:
    engine = _engine(tmp_path)
    return (
        PolicyRuleService(client=cast(SbxApi, client), engine=engine),
        engine,
    )


def _rule(
    rule_id: str,
    decision: str,
    resources: list[str],
    *,
    editable: bool = True,
) -> PolicyRule:
    return PolicyRule(
        id=rule_id,
        resource_type="network",
        decision=decision,
        resources=resources,
        editable=editable,
        sandbox_id="dotnet10",
        provenance={"created_via": "added" if editable else "provisioned"},
    )


async def test_allow_rule_succeeds_and_logs_output(tmp_path: Path) -> None:
    client = StubClient()
    service, engine = _service(tmp_path, client)

    op = service.submit_rule(sandbox="dotnet10", decision="allow", resources=["example.com:443"])
    assert op.type == "policy.rule"
    assert op.queue_class == "sandbox:dotnet10"
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.status for step in done.steps] == [
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
    ]
    assert client.calls == [
        ("ls",),
        ("allow", ["example.com:443"], "dotnet10"),
        ("ls",),
    ]
    texts = [line.text for line in engine.logs.read(op.id).lines]
    assert any("Added network allow rule" in text for text in texts)


async def test_deny_rule_uses_deny_command(tmp_path: Path) -> None:
    client = StubClient()
    service, engine = _service(tmp_path, client)
    op = service.submit_rule(sandbox="dotnet10", decision="deny", resources=["bad.example:443"])
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert ("deny", ["bad.example:443"], "dotnet10") in client.calls


async def test_conflict_fails_before_command(tmp_path: Path) -> None:
    client = StubClient([_rule("deny-1", "deny", ["example.com:443"])])
    service, engine = _service(tmp_path, client)

    op = service.submit_rule(sandbox="dotnet10", decision="allow", resources=["example.com:443"])
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "network.rule_conflict"
    assert done.error.params["existing"] == "deny-1"
    assert done.error.hints == ["network.hint.remove_existing"]
    assert ("allow", ["example.com:443"], "dotnet10") not in client.calls
    assert done.steps[0].status is StepStatus.FAILED


async def test_not_applied_fails_when_rule_missing_after_command(tmp_path: Path) -> None:
    client = StubClient(apply=False)
    service, engine = _service(tmp_path, client)

    op = service.submit_rule(sandbox="dotnet10", decision="allow", resources=["example.com:443"])
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "network.rule_not_applied"
    assert done.steps[-1].status is StepStatus.FAILED


async def test_remove_editable_rule_succeeds(tmp_path: Path) -> None:
    client = StubClient([_rule("local-1", "allow", ["example.com:443"])])
    service, engine = _service(tmp_path, client)

    op = service.submit_remove(sandbox="dotnet10", rule_id="local-1")
    assert op.type == "policy.rule.remove"
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert ("rm", "local-1", "dotnet10") in client.calls
    assert client.rules == []
    texts = [line.text for line in engine.logs.read(op.id).lines]
    assert any("Removed rule local-1" in text for text in texts)


async def test_remove_immutable_rule_fails_with_code(tmp_path: Path) -> None:
    client = StubClient([_rule("kit-1", "allow", ["**"], editable=False)])
    service, engine = _service(tmp_path, client)

    op = service.submit_remove(sandbox="dotnet10", rule_id="kit-1")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "network.rule_immutable"
    assert ("rm", "kit-1", "dotnet10") not in client.calls


class BlockingClient(StubClient):
    """Команда правила висит, пока её не отменят через хост cancel_active."""

    def __init__(self) -> None:
        super().__init__()
        self.started = threading.Event()
        self.release = threading.Event()

    def policy_allow(
        self,
        resources: Sequence[str],
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str:
        self.calls.append(("allow", list(resources), sandbox))
        del protocol
        self.started.set()
        self.release.wait(5)
        return "stopped"

    def cancel_active(self) -> int:
        self.cancelled += 1
        self.release.set()
        return 1


async def test_cancel_stops_running_rule_command(tmp_path: Path) -> None:
    client = BlockingClient()
    service, engine = _service(tmp_path, client)
    op = service.submit_rule(sandbox="dotnet10", decision="allow", resources=["example.com:443"])
    try:
        assert await asyncio.to_thread(client.started.wait, 3)
        assert engine.cancel(op.id) is not None
        done = await engine.wait_terminal(op.id, timeout=5)
    finally:
        client.release.set()
    assert done.status is OperationStatus.INTERRUPTED
    assert client.cancelled >= 1


async def test_remove_missing_rule_fails_with_code(tmp_path: Path) -> None:
    client = StubClient([])
    service, engine = _service(tmp_path, client)

    op = service.submit_remove(sandbox="dotnet10", rule_id="ghost")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "network.rule_not_found"
