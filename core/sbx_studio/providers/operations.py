"""Обработчик операции ``provider.switch``: смена провайдера без пересборки (FR-PRV-04).

Шаги ``check`` → ``rules`` → ``key`` → ``config`` → ``verify``. Работающий
сервер агента сам подхватывает записанный ``opencode.json`` без перезапуска
(проверено пробой 16.12.2026, ``tools/checks/provider/RESULTS.md``), поэтому
перезапуск сервера здесь не выполняется. Для ``name = None`` файл конфигурации
удаляется - песочница возвращается к провайдеру образа.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from typing import TYPE_CHECKING

from pydantic import JsonValue

from sbx_studio.library.models import Provider
from sbx_studio.library.service import Library
from sbx_studio.network.rules import denied_resources, granted_resources
from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.providers.service import (
    parse_agent_config,
    provider_models,
    provider_secret_env,
)
from sbx_studio.render.ports import ProviderSource
from sbx_studio.render.render import opencode_config
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import PolicyRules
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

if TYPE_CHECKING:
    from sbx_studio.providers.service import ProviderService

_STEP_TITLES: dict[str, str] = {
    "check": "step.provider.check",
    "rules": "step.provider.rules",
    "key": "step.provider.key",
    "config": "step.provider.config",
    "verify": "step.provider.verify",
}

_NOT_FOUND_DETAIL = "cli.sandbox_not_found.cause"


def _title(step_id: str) -> Localized:
    return Localized(code=_STEP_TITLES[step_id])


def _is_not_found(error: SbxError) -> bool:
    if error.body.code == "sandbox.not_found":
        return True
    if any(detail.code == _NOT_FOUND_DETAIL for detail in error.body.details):
        return True
    lowered = error.raw.lower()
    return "sandbox" in lowered and "not found" in lowered


def _sandbox_not_running(name: str, state: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="provider.sandbox_not_running",
            params={"name": name, "state": state},
            technical=f"sandbox {name} is not running: {state}",
        )
    )


def _provider_hosts(bound: Library, provider: Provider) -> list[str]:
    """Хосты сетевых групп и служб хоста провайдера без повторов."""
    hosts: list[str] = []
    for group_id in provider.network.groups:
        group = bound.read_document("group", group_id).model
        for host in group.hosts:
            if host and host not in hosts:
                hosts.append(host)
    for host in provider.network.host_services:
        if host and host not in hosts:
            hosts.append(host)
    return hosts


def _rules_missing(
    rules: PolicyRules, sandbox: str, hosts: Sequence[str]
) -> tuple[list[str], set[str]]:
    granted = granted_resources(rules, sandbox, hosts)
    denied = denied_resources(rules, sandbox, hosts)
    missing = [host for host in hosts if host not in granted and host not in denied]
    return missing, denied


async def _policy_allow(
    ctx: OperationContext, client: SbxApi, resources: list[str], sandbox: str
) -> str:
    def invoke(**kwargs: object) -> str:
        del kwargs
        return client.policy_allow(resources, sandbox=sandbox)

    return await call_cli(ctx, client, invoke)


def _verify_ids(provider: Provider) -> list[str]:
    ids = [item.id for item in provider.models if item.id]
    if provider.default_model and provider.default_model not in ids:
        ids.append(provider.default_model)
    return ids


async def run_switch(
    ctx: OperationContext,
    service: ProviderService,
    sandbox: str,
    name: str | None,
) -> None:
    """Выполняет операцию ``provider.switch``: check → rules → key → config → verify."""
    client = service.require_client()
    await checkpoint(ctx)

    ctx.step("check", _title("check"), StepStatus.RUNNING)
    try:
        info = await call_cli(ctx, client, client.inspect, sandbox)
    except SbxError as error:
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"found": False})
        if _is_not_found(error):
            raise _sandbox_not_running(sandbox, "not_found") from error
        raise
    if info.state != "running":
        await ctx.log(f"sandbox {sandbox} is not running: {info.state}", level=LogLevel.ERROR)
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"state": info.state})
        raise _sandbox_not_running(sandbox, info.state)

    bound = service.current_library()
    providers = dict(provider_models(bound))
    try:
        templates = await call_cli(ctx, client, client.list_all_templates)
    except SbxError:
        templates = []
    image = await asyncio.to_thread(service.sandbox_image, info, templates)
    image_provider = image.provider if image is not None else None
    agent_kind = image.agent.kind if image is not None else (info.agent or "")
    if agent_kind != "opencode":
        await ctx.log(
            f"sandbox {sandbox} image agent {agent_kind or 'unknown'} is not opencode",
            level=LogLevel.ERROR,
        )
        ctx.step(
            "check",
            _title("check"),
            StepStatus.FAILED,
            detail={"agent": agent_kind},
        )
        raise CodeError(
            ErrorBody(
                code="provider.agent_unsupported",
                params={"sandbox": sandbox, "agent": agent_kind},
                technical=f"sandbox {sandbox} agent kind {agent_kind!r} is not supported",
            )
        )
    selected_model: Provider | None = None
    if name is not None:
        selected_model = providers.get(name)
        if selected_model is None:
            await ctx.log(f"provider {name} is not in the library", level=LogLevel.ERROR)
            ctx.step("check", _title("check"), StepStatus.FAILED, detail={"provider": name})
            raise CodeError(
                ErrorBody(
                    code="provider.not_found",
                    params={"value": name},
                    technical=f"provider {name} not found in library",
                )
            )
    try:
        config_text = await call_cli(ctx, client, client.read_agent_config, sandbox)
    except SbxError:
        ctx.step("check", _title("check"), StepStatus.FAILED)
        raise
    config_exists = config_text is not None
    current: str | None = None
    config_broken = False
    if config_text is not None:
        current, config_broken = parse_agent_config(config_text)
    # Возврат к провайдеру образа: конфигурацию образа восстанавливаем, если
    # у образа есть провайдер; иначе файла конфигурации быть не должно.
    target = image_provider if name is None else name
    same = config_exists and not config_broken and current == target
    if name is None and image_provider is None:
        same = not config_exists
    if same:
        ctx.step(
            "check",
            _title("check"),
            StepStatus.SUCCEEDED,
            detail={"changed": False, "current": current},
        )
        for step_id in ("rules", "key", "config", "verify"):
            ctx.step(step_id, _title(step_id), StepStatus.SKIPPED)
        return
    ctx.step(
        "check",
        _title("check"),
        StepStatus.SUCCEEDED,
        detail={"changed": True, "current": current},
    )
    await checkpoint(ctx)

    # --- rules ------------------------------------------------------------
    ctx.step("rules", _title("rules"), StepStatus.RUNNING)
    target_model = selected_model if name is not None else providers.get(image_provider or "")
    hosts = _provider_hosts(bound, target_model) if target_model is not None else []
    rules_detail: dict[str, JsonValue] = {"added": 0, "total": len(hosts)}
    if not hosts:
        ctx.step("rules", _title("rules"), StepStatus.SKIPPED, detail=rules_detail)
    else:
        try:
            current_rules = await call_cli(ctx, client, client.policy_list)
        except SbxError:
            ctx.step("rules", _title("rules"), StepStatus.FAILED, detail=rules_detail)
            raise
        missing, denied = _rules_missing(current_rules, sandbox, hosts)
        for host in sorted(denied):
            await ctx.log(
                f"host {host} stays denied by a local rule of sandbox {sandbox}",
                level=LogLevel.WARNING,
            )
        if not missing:
            await ctx.log(f"network rules already granted: {len(hosts)} hosts")
            ctx.step("rules", _title("rules"), StepStatus.SKIPPED, detail=rules_detail)
        else:
            await ctx.log(f"granting {len(missing)} network rules to sandbox {sandbox}")
            try:
                output = await _policy_allow(ctx, client, missing, sandbox)
                for line in output.splitlines():
                    if line.strip():
                        await ctx.log(line)
                fresh_rules = await call_cli(ctx, client, client.policy_list)
            except SbxError:
                ctx.step(
                    "rules",
                    _title("rules"),
                    StepStatus.FAILED,
                    detail={"added": len(missing), "total": len(hosts)},
                )
                raise
            covered = granted_resources(fresh_rules, sandbox, hosts)
            still_missing = [host for host in hosts if host not in covered and host not in denied]
            if still_missing:
                await ctx.log(
                    f"network rules incomplete: {len(still_missing)} hosts are not covered",
                    level=LogLevel.ERROR,
                )
                ctx.step(
                    "rules",
                    _title("rules"),
                    StepStatus.FAILED,
                    detail={"added": len(missing), "total": len(hosts)},
                )
                raise CodeError(
                    ErrorBody(
                        code="provider.rules_incomplete",
                        params={"missing": len(still_missing)},
                        technical=(
                            f"{len(still_missing)} of {len(hosts)} hosts "
                            "are not covered by allow rules"
                        ),
                    )
                )
            rules_detail = {"added": len(missing), "total": len(hosts)}
            await ctx.log(f"network rules granted: {len(missing)} of {len(hosts)} hosts added")
            ctx.step("rules", _title("rules"), StepStatus.SUCCEEDED, detail=rules_detail)
    await checkpoint(ctx)

    # --- key --------------------------------------------------------------
    provider_env = provider_secret_env(target_model) if target_model is not None else None
    if provider_env is None:
        ctx.step("key", _title("key"), StepStatus.SKIPPED)
    else:
        ctx.step("key", _title("key"), StepStatus.RUNNING)
        try:
            has_env = await call_cli(ctx, client, client.sandbox_has_env, sandbox, provider_env)
        except SbxError:
            ctx.step("key", _title("key"), StepStatus.FAILED)
            raise
        if not has_env:
            await ctx.log(
                f"sandbox {sandbox} has no variable {provider_env} required by provider {target}",
                level=LogLevel.ERROR,
            )
            ctx.step(
                "key",
                _title("key"),
                StepStatus.FAILED,
                detail={"provider": target or "", "env": provider_env},
            )
            raise CodeError(
                ErrorBody(
                    code="provider.key_missing",
                    params={"provider": target or "", "env": provider_env},
                    hints=["provider.hint.recreate_sandbox"],
                    technical=(
                        f"sandbox {sandbox} has no variable {provider_env}; "
                        "recreate the sandbox after saving the secret"
                    ),
                )
            )
        ctx.step("key", _title("key"), StepStatus.SUCCEEDED)
    await checkpoint(ctx)

    # --- config -----------------------------------------------------------
    ctx.step("config", _title("config"), StepStatus.RUNNING)
    try:
        if target_model is not None:
            content = opencode_config(ProviderSource(target or "", target_model)).encode("utf-8")
            await call_cli(ctx, client, client.write_agent_config, sandbox, content)
            await ctx.log(f"agent provider set to {target}")
            ctx.step(
                "config",
                _title("config"),
                StepStatus.SUCCEEDED,
                detail={"provider": target},
            )
        else:
            await call_cli(ctx, client, client.remove_agent_config, sandbox)
            await ctx.log(f"agent provider reset to image default in sandbox {sandbox}")
            ctx.step(
                "config",
                _title("config"),
                StepStatus.SUCCEEDED,
                detail={"removed": True},
            )
    except SbxError:
        ctx.step("config", _title("config"), StepStatus.FAILED)
        raise
    await checkpoint(ctx)

    # --- verify -----------------------------------------------------------
    verify_name = target
    verify_model = target_model
    expected = _verify_ids(verify_model) if verify_model is not None else []
    if verify_name is None or verify_model is None:
        ctx.step(
            "verify",
            _title("verify"),
            StepStatus.SKIPPED,
            detail={"reason": "no_provider"},
        )
    elif not expected:
        ctx.step(
            "verify",
            _title("verify"),
            StepStatus.SKIPPED,
            detail={"reason": "no_models"},
        )
    else:
        ctx.step("verify", _title("verify"), StepStatus.RUNNING)
        try:
            lines = await call_cli(ctx, client, client.agent_models, sandbox)
        except SbxError:
            ctx.step("verify", _title("verify"), StepStatus.FAILED)
            raise
        wanted = {f"{verify_name}/{model_id}" for model_id in expected}
        found = any(line.strip() in wanted for line in lines)
        if not found:
            await ctx.log(
                f"agent models do not contain provider {verify_name}: "
                f"expected one of {len(expected)} models",
                level=LogLevel.ERROR,
            )
            ctx.step(
                "verify",
                _title("verify"),
                StepStatus.FAILED,
                detail={"provider": verify_name},
            )
            raise CodeError(
                ErrorBody(
                    code="provider.verify_failed",
                    params={"provider": verify_name, "sandbox": sandbox},
                    technical=(
                        f"opencode models in sandbox {sandbox} has no model of "
                        f"provider {verify_name}"
                    ),
                )
            )
        await ctx.log(f"provider {verify_name} is active in sandbox {sandbox}")
        ctx.step(
            "verify",
            _title("verify"),
            StepStatus.SUCCEEDED,
            detail={"provider": verify_name},
        )


__all__ = ["run_switch"]
