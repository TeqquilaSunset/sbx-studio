"""Операции сетевых правил песочницы: ``policy.rule`` и ``policy.rule.remove`` (FR-NET-04).

Правило добавляется одной операцией: проверка противоположного решения в той
же области (конфликт — ``network.rule_conflict`` с подсказкой сначала удалить
существующее), команда ``sbx policy allow/deny network --sandbox``, повторное
чтение правил и сверка, что новое правило на месте (``network.rule_not_applied``).
Вывод CLI пишется в журнал операции. Отмена — штатная: хост ``cancel_active``
останавливает дерево процессов идущей команды. Правило действует без
перезапуска песочницы — это проверено настоящей пробой.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable, Sequence
from typing import Literal

from sbx_studio.network.rules import (
    conflicting_rules,
    rule_applied,
    sandbox_rule_records,
)
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation, StepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import PolicyRules
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

RuleDecision = Literal["allow", "deny"]

_STEP_TITLES: dict[str, str] = {
    "check": "step.policy.check",
    "apply": "step.policy.apply",
    "remove": "step.policy.remove",
    "verify": "step.policy.verify",
}


def _step_title(step_id: str) -> Localized:
    return Localized(code=_STEP_TITLES[step_id])


class PolicyRuleService:
    """Служба операций сетевых правил; без клиента ``sbx`` операции не подаются."""

    def __init__(self, *, client: SbxApi | None, engine: OperationEngine) -> None:
        self._client = client
        self._engine = engine

    def submit_rule(
        self, *, sandbox: str, decision: RuleDecision, resources: Sequence[str]
    ) -> Operation:
        items = list(resources)
        return self._engine.submit(
            lambda ctx: _run_rule(ctx, self, sandbox, decision, items),
            type="policy.rule",
            title=Localized(
                code="op.policy.rule",
                params={
                    "sandbox": sandbox,
                    "decision": decision,
                    "resources": ", ".join(items),
                },
            ),
            object=sandbox,
            cancellable=True,
        )

    def submit_remove(self, *, sandbox: str, rule_id: str) -> Operation:
        return self._engine.submit(
            lambda ctx: _run_remove(ctx, self, sandbox, rule_id),
            type="policy.rule.remove",
            title=Localized(
                code="op.policy.rule.remove",
                params={"sandbox": sandbox, "ruleId": rule_id},
            ),
            object=sandbox,
            cancellable=True,
        )

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client


async def _checkpoint(ctx: OperationContext) -> None:
    if ctx.cancel.is_set():
        raise asyncio.CancelledError


async def _call_cli[T](ctx: OperationContext, api: SbxApi, call: Callable[[], T]) -> T:
    """Вызов CLI в потоке с отменой: ``cancel_active`` останавливает дерево процессов."""
    await _checkpoint(ctx)
    task = asyncio.ensure_future(asyncio.to_thread(call))
    cancelled = asyncio.ensure_future(ctx.cancel.wait())
    try:
        await asyncio.wait({task, cancelled}, return_when=asyncio.FIRST_COMPLETED)
        if ctx.cancel.is_set():
            # Команда короткая, но её процесс должен умереть вместе с операцией.
            await asyncio.to_thread(api.cancel_active)
            raise asyncio.CancelledError
        return task.result()
    finally:
        cancelled.cancel()
        if not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task


async def _log_output(ctx: OperationContext, output: str, command: str) -> None:
    await ctx.log(f"command: {command}")
    lines = output.splitlines()
    if not lines:
        await ctx.log("(no output)", level=LogLevel.DEBUG)
    for line in lines:
        await ctx.log(line)


async def _run_rule(
    ctx: OperationContext,
    service: PolicyRuleService,
    sandbox: str,
    decision: RuleDecision,
    resources: list[str],
) -> None:
    api = service.require_client()
    await _checkpoint(ctx)
    ctx.step("check", _step_title("check"), StepStatus.RUNNING)
    current = await _call_cli(ctx, api, api.policy_list)
    await ctx.log(f"policy ls: {len(current.rules)} rules")
    conflicts = conflicting_rules(current, sandbox, decision, resources)
    if conflicts:
        existing = ", ".join(rule.id for rule in conflicts)
        await ctx.log(f"rule conflict with: {existing}", level=LogLevel.ERROR)
        ctx.step(
            "check",
            _step_title("check"),
            StepStatus.FAILED,
            detail={"conflicts": len(conflicts)},
        )
        raise CodeError(
            ErrorBody(
                code="network.rule_conflict",
                params={
                    "sandbox": sandbox,
                    "decision": decision,
                    "existing": existing,
                },
                hints=["network.hint.remove_existing"],
                technical=f"opposite decision already exists for sandbox {sandbox}: {existing}",
            )
        )
    ctx.step("check", _step_title("check"), StepStatus.SUCCEEDED, detail={"conflicts": 0})

    await _checkpoint(ctx)
    ctx.step("apply", _step_title("apply"), StepStatus.RUNNING)
    if decision == "allow":
        output = await _call_cli(ctx, api, lambda: api.policy_allow(resources, sandbox=sandbox))
        command = f"sbx policy allow network --sandbox {sandbox} {','.join(resources)}"
    else:
        output = await _call_cli(ctx, api, lambda: api.policy_deny(resources, sandbox=sandbox))
        command = f"sbx policy deny network --sandbox {sandbox} {','.join(resources)}"
    await _log_output(ctx, output, command)
    ctx.step(
        "apply",
        _step_title("apply"),
        StepStatus.SUCCEEDED,
        detail={"resources": len(resources)},
    )

    await _checkpoint(ctx)
    ctx.step("verify", _step_title("verify"), StepStatus.RUNNING)
    fresh: PolicyRules = await _call_cli(ctx, api, api.policy_list)
    if not rule_applied(fresh, sandbox, decision, resources):
        await ctx.log(
            f"rule not found after apply: decision={decision}, resources={','.join(resources)}",
            level=LogLevel.ERROR,
        )
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED, detail={"applied": False})
        raise CodeError(
            ErrorBody(
                code="network.rule_not_applied",
                params={
                    "sandbox": sandbox,
                    "decision": decision,
                    "resources": ", ".join(resources),
                },
                technical=f"rule {decision} for {resources} is missing after policy command",
            )
        )
    await ctx.log(f"verified: {decision} rule for {','.join(resources)} is active")
    ctx.step("verify", _step_title("verify"), StepStatus.SUCCEEDED, detail={"applied": True})


async def _run_remove(
    ctx: OperationContext, service: PolicyRuleService, sandbox: str, rule_id: str
) -> None:
    api = service.require_client()
    await _checkpoint(ctx)
    ctx.step("check", _step_title("check"), StepStatus.RUNNING)
    current = await _call_cli(ctx, api, api.policy_list)
    target = next(
        (rule for rule in sandbox_rule_records(current, sandbox) if rule.id == rule_id),
        None,
    )
    if target is None:
        ctx.step("check", _step_title("check"), StepStatus.FAILED, detail={"found": False})
        raise CodeError(
            ErrorBody(
                code="network.rule_not_found",
                params={"sandbox": sandbox, "ruleId": rule_id},
                technical=f"rule {rule_id} is not a network rule of sandbox {sandbox}",
            )
        )
    if not target.editable:
        ctx.step("check", _step_title("check"), StepStatus.FAILED, detail={"editable": False})
        raise CodeError(
            ErrorBody(
                code="network.rule_immutable",
                params={"sandbox": sandbox, "ruleId": rule_id},
                technical=f"rule {rule_id} of sandbox {sandbox} is not editable",
            )
        )
    ctx.step("check", _step_title("check"), StepStatus.SUCCEEDED, detail={"editable": True})

    await _checkpoint(ctx)
    ctx.step("remove", _step_title("remove"), StepStatus.RUNNING)
    output = await _call_cli(ctx, api, lambda: api.policy_remove(rule_id=rule_id, sandbox=sandbox))
    await _log_output(ctx, output, f"sbx policy rm network --sandbox {sandbox} --id {rule_id}")
    ctx.step("remove", _step_title("remove"), StepStatus.SUCCEEDED, detail={"removed": 1})

    await _checkpoint(ctx)
    ctx.step("verify", _step_title("verify"), StepStatus.RUNNING)
    fresh = await _call_cli(ctx, api, api.policy_list)
    still = any(rule.id == rule_id for rule in sandbox_rule_records(fresh, sandbox))
    if still:
        await ctx.log(f"rule {rule_id} is still present after removal", level=LogLevel.ERROR)
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED, detail={"removed": False})
        raise CodeError(
            ErrorBody(
                code="network.rule_not_removed",
                params={"sandbox": sandbox, "ruleId": rule_id},
                technical=f"rule {rule_id} of sandbox {sandbox} is still present",
            )
        )
    await ctx.log(f"verified: rule {rule_id} is removed")
    ctx.step("verify", _step_title("verify"), StepStatus.SUCCEEDED, detail={"removed": True})


__all__ = ["PolicyRuleService", "RuleDecision"]
