"""Обработчики операций песочниц: создание, запуск, остановка, перезапуск, удаление.

Каждая операция состоит из шагов ``check`` -> действие -> ``verify`` и сверяет
состояние песочницы через ``sbx inspect`` или ``sbx ls``. Создание проверяет
имя, занятость, наличие шаблона и рабочих папок; удаление защищает системную
песочницу сборщика без расширенного режима и требует совпадения имени
подтверждения, если оно задано. Значения переменных окружения регистрируются
в фильтре сокрытия операции и в журнал не попадают.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Literal

from pydantic import JsonValue

from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sandboxes.environment import with_proxy_exceptions
from sbx_studio.sandboxes.ports import first_busy_port, port_busy_error
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import (
    SANDBOX_NAME_MAX,
    SANDBOX_NAME_MIN,
    sandbox_name_problem,
    split_workspace_spec,
)
from sbx_studio.sbx.models import SandboxInfo, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

if TYPE_CHECKING:
    from sbx_studio.sandboxes.service import SandboxService

#: Системная песочница — сборщик китов, которую поднимает сам ``sbx``.
SYSTEM_SANDBOX_NAME = "sbx-kit-builder"
SYSTEM_SANDBOX_AGENT = "sbx-kit-builder"
#: Подробность ошибки CLI «песочницы нет» (``sbx/error_catalog.py``).
NOT_FOUND_DETAIL = "cli.sandbox_not_found.cause"

_STEP_TITLES: dict[str, str] = {
    "check": "step.sandbox.check",
    "create": "step.sandbox.create",
    "verify": "step.sandbox.verify",
    "start": "step.sandbox.start",
    "stop": "step.sandbox.stop",
    "remove": "step.sandbox.remove",
}


def _step_title(step_id: str) -> Localized:
    return Localized(code=_STEP_TITLES[step_id])


def _is_not_found(error: SbxError) -> bool:
    if error.body.code == "sandbox.not_found":
        return True
    if any(detail.code == NOT_FOUND_DETAIL for detail in error.body.details):
        return True
    lowered = error.raw.lower()
    return "sandbox" in lowered and "not found" in lowered


def _not_found(name: str, error: SbxError | None = None) -> CodeError:
    body = error.body if error is not None else None
    return CodeError(
        ErrorBody(
            code="sandbox.not_found",
            params={"name": name},
            technical=body.technical if body is not None else f"sandbox {name} not found",
            details=list(body.details) if body is not None else [],
            hints=list(body.hints) if body is not None else [],
            output=body.output if body is not None else "",
        )
    )


def _state_error(state: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="sandbox.not_running",
            params={"state": state},
            technical=f"sandbox is not in the expected state: {state}",
        )
    )


def _template_reference(template: TemplateImage) -> str:
    """Ссылка шаблона в форме ``[домен/]путь:тег`` для сверки с запросом."""
    repository = template.repository.strip()
    first = repository.split("/", 1)[0]
    if "." not in first and ":" not in first and first != "localhost":
        repository = "docker.io/library/" + repository
    return f"{repository}:{template.tag}" if template.tag else repository


def _template_matches(template: TemplateImage, requested: str) -> bool:
    """Запрос совпал с записью хранилища — полной или исходной ссылкой."""
    stored = _template_reference(template)
    raw = f"{template.repository}:{template.tag}" if template.tag else template.repository
    return requested in (stored, raw)


def _workspace_count(info: SandboxInfo) -> int:
    """Число рабочих папок песочницы: основная (если есть) и дополнительные."""
    count = len(info.additional_workspaces)
    if info.workspace:
        count += 1
    return count


async def _verify_state(
    ctx: OperationContext,
    client: SbxApi,
    name: str,
    expected: str,
    *,
    step_id: str = "verify",
) -> None:
    ctx.step(step_id, _step_title("verify"), StepStatus.RUNNING)
    try:
        info = await call_cli(ctx, client, client.inspect, name)
    except SbxError as error:
        ctx.step(step_id, _step_title("verify"), StepStatus.FAILED)
        if _is_not_found(error):
            raise _not_found(name, error) from error
        raise
    if info.state != expected:
        await ctx.log(
            f"sandbox {name} state is {info.state}, expected {expected}",
            level=LogLevel.ERROR,
        )
        ctx.step(
            step_id,
            _step_title("verify"),
            StepStatus.FAILED,
            detail={"state": info.state},
        )
        raise _state_error(info.state)
    ctx.step(step_id, _step_title("verify"), StepStatus.SUCCEEDED)


async def _start_step(ctx: OperationContext, client: SbxApi, name: str) -> None:
    ctx.step("start", _step_title("start"), StepStatus.RUNNING)
    await ctx.log(f"starting sandbox {name}")
    try:
        await call_cli(ctx, client, client.start_sandbox, name)
    except SbxError:
        ctx.step("start", _step_title("start"), StepStatus.FAILED)
        raise
    ctx.step("start", _step_title("start"), StepStatus.SUCCEEDED)


# --- создание ----------------------------------------------------------------


async def run_create(
    ctx: OperationContext,
    service: SandboxService,
    name: str,
    *,
    template: str | None,
    agent: str,
    workspaces: Sequence[str],
    env: Mapping[str, str],
    cpus: int | None,
    memory: str | None,
    publish: Sequence[str],
    skills: Literal["off", "readonly", "readwrite"] | None = None,
) -> None:
    client = service.require_client()
    # Значения переменных окружения живут только в памяти операции и скрываются
    # в её журнале и теле ошибки (NFR-SEC-07); сама строка команды не пишется.
    for value in env.values():
        ctx.secret(value)
    # Исключения прокси с адресом привязки — как у запуска профиля: без них
    # хук автостарта сервера агента ждёт прокси при каждом входе в оболочку (CH-09).
    create_env = with_proxy_exceptions(env)
    for value in create_env.values():
        ctx.secret(value)

    await checkpoint(ctx)
    ctx.step("check", _step_title("check"), StepStatus.RUNNING)
    problem = sandbox_name_problem(name)
    if problem is not None:
        await ctx.log(f"sandbox name {name!r} is invalid: {problem}", level=LogLevel.ERROR)
        ctx.step("check", _step_title("check"), StepStatus.FAILED, detail={"reason": problem})
        raise CodeError(
            ErrorBody(
                code="sandbox.name_invalid",
                params={"name": name, "reason": problem},
                technical=(
                    f"sandbox name {name!r} is invalid: {problem} "
                    f"({SANDBOX_NAME_MIN}-{SANDBOX_NAME_MAX} chars)"
                ),
            )
        )
    summaries = await call_cli(ctx, client, client.list_sandboxes)
    if any(summary.name == name for summary in summaries):
        await ctx.log(f"sandbox {name} already exists", level=LogLevel.ERROR)
        ctx.step("check", _step_title("check"), StepStatus.FAILED, detail={"name": name})
        raise CodeError(
            ErrorBody(
                code="sandbox.already_exists",
                params={"name": name},
                technical=f"sandbox {name} already exists",
            )
        )
    if template is not None:
        templates = await call_cli(ctx, client, client.list_all_templates)
        if not any(_template_matches(item, template) for item in templates):
            await ctx.log(f"template {template} is not in the sbx store", level=LogLevel.ERROR)
            ctx.step(
                "check",
                _step_title("check"),
                StepStatus.FAILED,
                detail={"reference": template},
            )
            raise CodeError(
                ErrorBody(
                    code="template.not_found",
                    params={"reference": template},
                    technical=f"template {template} is not in the sbx store",
                )
            )
    for workspace in workspaces:
        # Мастер формы шлёт спецификацию ``хост[:путь-внутри[:ro]]``: на хосте
        # проверяется только папка, цель и «только чтение» — аргументы sbx.
        host, _target, _read_only = split_workspace_spec(workspace)
        if not await asyncio.to_thread(Path(host).is_dir):
            await ctx.log(f"workspace folder not found: {host}", level=LogLevel.ERROR)
            ctx.step(
                "check",
                _step_title("check"),
                StepStatus.FAILED,
                detail={"path": host},
            )
            raise CodeError(
                ErrorBody(
                    code="sandbox.folder_not_found",
                    params={"path": host},
                    technical=f"workspace folder not found or not a directory: {host}",
                )
            )
    # Занятый порт хоста закончился бы ошибкой публикации без указания, кто его держит.
    busy = await first_busy_port(client, publish)
    if busy is not None:
        port, owner = busy
        await ctx.log(
            f"host port {port} is already in use" + (f" by sandbox {owner}" if owner else ""),
            level=LogLevel.ERROR,
        )
        ctx.step("check", _step_title("check"), StepStatus.FAILED, detail={"port": port})
        raise port_busy_error("sandbox.port_busy", "sandbox.hint.port_busy", port, owner)
    ctx.step("check", _step_title("check"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("create", _step_title("create"), StepStatus.RUNNING)
    await ctx.log(f"creating sandbox {name}")
    # Значения по умолчанию не передаём: подменный клиент может знать только
    # нужные ему параметры, а настоящий подставит их сам.
    options: dict[str, object] = {"template": template}
    if agent != "shell":
        options["agent"] = agent
    if workspaces:
        options["workspaces"] = list(workspaces)
    options["env"] = create_env
    if cpus is not None:
        options["cpus"] = cpus
    if memory is not None:
        options["memory"] = memory
    if publish:
        options["publish"] = list(publish)
    options["skills"] = skills
    try:
        created = await call_cli(ctx, client, client.create_sandbox, name, **options)
    except SbxError:
        ctx.step("create", _step_title("create"), StepStatus.FAILED)
        raise
    await ctx.log(f"sandbox {created.name or name} created")
    ctx.step("create", _step_title("create"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    await _verify_state(ctx, client, name, "running")


# --- запуск ------------------------------------------------------------------


async def run_start(ctx: OperationContext, service: SandboxService, name: str) -> None:
    client = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _step_title("check"), StepStatus.RUNNING)
    try:
        info = await call_cli(ctx, client, client.inspect, name)
    except SbxError as error:
        ctx.step("check", _step_title("check"), StepStatus.FAILED, detail={"found": False})
        if _is_not_found(error):
            raise _not_found(name, error) from error
        raise
    ctx.step("check", _step_title("check"), StepStatus.SUCCEEDED)
    if info.state == "running":
        await ctx.log(f"sandbox {name} is already running")
        ctx.step("start", _step_title("start"), StepStatus.SKIPPED, detail={"already": True})
        return

    await checkpoint(ctx)
    await _start_step(ctx, client, name)
    await checkpoint(ctx)
    await _verify_state(ctx, client, name, "running")


# --- остановка и перезапуск --------------------------------------------------


async def run_stop(
    ctx: OperationContext,
    service: SandboxService,
    name: str,
    *,
    restart: bool,
) -> None:
    client = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _step_title("check"), StepStatus.RUNNING)
    try:
        info = await call_cli(ctx, client, client.inspect, name)
    except SbxError as error:
        ctx.step("check", _step_title("check"), StepStatus.FAILED, detail={"found": False})
        if _is_not_found(error):
            raise _not_found(name, error) from error
        raise
    ctx.step("check", _step_title("check"), StepStatus.SUCCEEDED)

    if info.state == "stopped":
        if not restart:
            await ctx.log(f"sandbox {name} is already stopped")
            ctx.step("stop", _step_title("stop"), StepStatus.SKIPPED, detail={"already": True})
            return
        ctx.step("stop", _step_title("stop"), StepStatus.SKIPPED, detail={"already": True})
    else:
        await checkpoint(ctx)
        ctx.step("stop", _step_title("stop"), StepStatus.RUNNING)
        await ctx.log(f"stopping sandbox {name}")
        try:
            await call_cli(ctx, client, client.stop_sandbox, name)
        except SbxError:
            ctx.step("stop", _step_title("stop"), StepStatus.FAILED)
            raise
        ctx.step("stop", _step_title("stop"), StepStatus.SUCCEEDED)
        await checkpoint(ctx)
        await _verify_state(ctx, client, name, "stopped")

    if not restart:
        return
    await checkpoint(ctx)
    await _start_step(ctx, client, name)
    await checkpoint(ctx)
    await _verify_state(ctx, client, name, "running", step_id="verify-start")


# --- удаление ----------------------------------------------------------------


async def verify_sandbox_removed(ctx: OperationContext, client: SbxApi, name: str) -> None:
    """Сверка отсутствия песочницы в списке ``sbx ls``; осталась — ``sandbox.not_removed``."""
    remaining = await call_cli(ctx, client, client.list_sandboxes)
    if any(summary.name == name for summary in remaining):
        await ctx.log(f"sandbox {name} is still present after removal", level=LogLevel.ERROR)
        raise CodeError(
            ErrorBody(
                code="sandbox.not_removed",
                params={"name": name},
                technical=f"sandbox {name} is still present after removal",
            )
        )


async def remove_sandbox_force(ctx: OperationContext, client: SbxApi, name: str) -> None:
    """Удаляет песочницу ``sbx rm --force`` и сверяет отсутствие в списке.

    Общая часть удаления без шагов операции: шаги ведёт вызывающий обработчик.
    """
    await call_cli(ctx, client, client.remove_sandbox, name)
    await verify_sandbox_removed(ctx, client, name)


async def _remove_sandbox_steps(
    ctx: OperationContext,
    client: SbxApi,
    name: str,
    *,
    remove_step: str = "remove",
    verify_step: str = "verify",
) -> None:
    """Общая часть удаления: ``sbx rm --force`` и сверка отсутствия в списке."""
    await checkpoint(ctx)
    ctx.step(remove_step, _step_title("remove"), StepStatus.RUNNING)
    await ctx.log(f"removing sandbox {name}")
    try:
        await call_cli(ctx, client, client.remove_sandbox, name)
    except SbxError:
        ctx.step(remove_step, _step_title("remove"), StepStatus.FAILED)
        raise
    ctx.step(remove_step, _step_title("remove"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step(verify_step, _step_title("verify"), StepStatus.RUNNING)
    try:
        await verify_sandbox_removed(ctx, client, name)
    except CodeError:
        ctx.step(verify_step, _step_title("verify"), StepStatus.FAILED, detail={"removed": False})
        raise
    ctx.step(verify_step, _step_title("verify"), StepStatus.SUCCEEDED, detail={"removed": True})


async def run_remove(
    ctx: OperationContext,
    service: SandboxService,
    name: str,
    *,
    confirm_name: str | None,
    force: bool,
) -> None:
    del force  # адаптер всегда удаляет через ``sbx rm --force``
    client = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _step_title("check"), StepStatus.RUNNING)
    try:
        info = await call_cli(ctx, client, client.inspect, name)
    except SbxError as error:
        ctx.step("check", _step_title("check"), StepStatus.FAILED, detail={"found": False})
        if _is_not_found(error):
            raise _not_found(name, error) from error
        raise
    if (
        name == SYSTEM_SANDBOX_NAME or info.agent == SYSTEM_SANDBOX_AGENT
    ) and not service.settings.data.advanced_mode:
        await ctx.log(
            f"sandbox {name} is a system sandbox; advanced mode is required",
            level=LogLevel.ERROR,
        )
        ctx.step(
            "check",
            _step_title("check"),
            StepStatus.FAILED,
            detail={"system": True},
        )
        raise CodeError(
            ErrorBody(
                code="sandbox.system_protected",
                params={"name": name},
                technical=(
                    f"sandbox {name} is protected: deletion of system sandboxes "
                    "requires advanced mode"
                ),
            )
        )
    if confirm_name is not None and confirm_name != name:
        await ctx.log(f"confirmation name does not match sandbox {name}", level=LogLevel.ERROR)
        ctx.step(
            "check",
            _step_title("check"),
            StepStatus.FAILED,
            detail={"name": name},
        )
        raise CodeError(
            ErrorBody(
                code="sandbox.name_mismatch",
                params={"name": name},
                technical=f"confirmName does not match sandbox {name}",
            )
        )
    detail: dict[str, JsonValue] = {
        "running": info.state == "running",
        "secrets": "unknown",
        "workspaces": _workspace_count(info),
    }
    ctx.step("check", _step_title("check"), StepStatus.SUCCEEDED, detail=detail)

    await _remove_sandbox_steps(ctx, client, name)


async def run_cleanup(ctx: OperationContext, service: SandboxService, names: Sequence[str]) -> None:
    """Очистка остановленных песочниц по очереди: работающая и системная — пропуск."""
    client = service.require_client()
    total = len(names)
    failed = 0
    removed = 0
    skipped = 0
    for index, name in enumerate(names, start=1):
        await checkpoint(ctx)
        check_step = f"{name}:check"
        ctx.step(check_step, _step_title("check"), StepStatus.RUNNING)
        try:
            info = await call_cli(ctx, client, client.inspect, name)
        except SbxError as error:
            if _is_not_found(error):
                ctx.step(
                    check_step,
                    _step_title("check"),
                    StepStatus.SKIPPED,
                    detail={"reason": "not_found"},
                )
                await ctx.log(f"sandbox {name} is not found; skipped")
                skipped += 1
                ctx.progress(done=index, total=total)
                continue
            ctx.step(
                check_step,
                _step_title("check"),
                StepStatus.FAILED,
                detail={"reason": error.body.code},
            )
            await ctx.log(
                f"could not inspect sandbox {name}: {error.body.code}",
                level=LogLevel.ERROR,
            )
            failed += 1
            ctx.progress(done=index, total=total)
            continue
        if name == SYSTEM_SANDBOX_NAME or info.agent == SYSTEM_SANDBOX_AGENT:
            ctx.step(
                check_step,
                _step_title("check"),
                StepStatus.SKIPPED,
                detail={"reason": "system"},
            )
            await ctx.log(f"sandbox {name} is a system sandbox; skipped")
            skipped += 1
            ctx.progress(done=index, total=total)
            continue
        if info.state != "stopped":
            reason = "running" if info.state == "running" else info.state
            ctx.step(
                check_step,
                _step_title("check"),
                StepStatus.SKIPPED,
                detail={"reason": reason},
            )
            await ctx.log(f"sandbox {name} is {info.state}; skipped")
            skipped += 1
            ctx.progress(done=index, total=total)
            continue
        ctx.step(
            check_step, _step_title("check"), StepStatus.SUCCEEDED, detail={"state": info.state}
        )
        try:
            await _remove_sandbox_steps(
                ctx,
                client,
                name,
                remove_step=f"{name}:remove",
                verify_step=f"{name}:verify",
            )
        except Exception as error:
            code = error.body.code if isinstance(error, CodeError) else type(error).__name__
            await ctx.log(f"could not remove sandbox {name}: {code}", level=LogLevel.ERROR)
            failed += 1
        else:
            removed += 1
        ctx.progress(done=index, total=total)
    await ctx.log(
        f"cleanup finished: removed={removed}, skipped={skipped}, failed={failed}, total={total}"
    )
    if failed:
        raise CodeError(
            ErrorBody(
                code="sandbox.cleanup_failed",
                params={"failed": failed, "total": total},
                technical=f"{failed} of {total} sandbox cleanups failed",
            )
        )


__all__ = [
    "NOT_FOUND_DETAIL",
    "SYSTEM_SANDBOX_AGENT",
    "SYSTEM_SANDBOX_NAME",
    "remove_sandbox_force",
    "run_cleanup",
    "run_create",
    "run_remove",
    "run_start",
    "run_stop",
    "verify_sandbox_removed",
]
