"""Обработчики операций MCP-серверов: ``mcp.add/remove/load/unload``.

Каждая операция состоит из шагов ``check`` → ``command`` → ``verify``
(заголовки из ``STEP_TITLES``). ``check`` проверяет запрос и состояние
(сервер в списке, песочница существует; для ``unload`` — работает), ``command``
вызывает меняющую команду ``sbx``, ``verify`` сверяет результат по свежему
чтению: после ``add`` сервер есть в списке, после ``remove`` — нет, после
``load`` имя есть в ``mcp_servers`` песочницы, после ``unload`` — нет. Сбои
команды и сверки дают коды ``mcp.*_failed`` с ``exitCode``; отказ демо-режима
``sbx.demo_no_record`` проходит как есть.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from pydantic import JsonValue

from sbx_studio.mcp.service import (
    ADD_FAILED_CODE,
    LOAD_FAILED_CODE,
    NOT_FOUND_CODE,
    REMOVE_FAILED_CODE,
    SANDBOX_NOT_RUNNING_CODE,
    STEP_TITLES,
    UNLOAD_FAILED_CODE,
    validate_body,
)
from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.mcp import mcp_add_args
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

if TYPE_CHECKING:
    from sbx_studio.mcp.service import McpServerBody, McpService
    from sbx_studio.ops.engine import OperationContext

#: Отказ демо-режима доходит до операции как есть, без заворачивания.
_CLI_PASSTHROUGH_CODES = frozenset({"sbx.demo_no_record"})
#: Сколько символов вывода команды пишется в журнал операции.
OUTPUT_LOG_LIMIT = 400


def _step_title(step_id: str) -> Localized:
    return Localized(code=STEP_TITLES[step_id])


def _exit_code(error: SbxError) -> JsonValue:
    value = error.body.params.get("exitCode")
    if value is None and error.exit_code is not None:
        return error.exit_code
    return value


def _cli_failure(error: SbxError, code: str, what: str) -> CodeError:
    """Сбой команды — код операции; демо-отказ проходит без заворачивания."""
    if error.body.code in _CLI_PASSTHROUGH_CODES:
        return error
    return CodeError(
        ErrorBody(
            code=code,
            params={"exitCode": _exit_code(error)},
            technical=error.body.technical or f"{what}: {error.body.code}",
            details=list(error.body.details),
            hints=list(error.body.hints),
            output=error.body.output,
        )
    )


async def _log_output(ctx: OperationContext, output: str) -> None:
    """Текст вывода команды в журнал — не длиннее ``OUTPUT_LOG_LIMIT`` символов."""
    text = output.strip()
    if text:
        await ctx.log(text[:OUTPUT_LOG_LIMIT])


async def _list_names(
    ctx: OperationContext,
    api: SbxApi,
    *,
    failure_code: str,
    what: str,
) -> set[str]:
    try:
        items = await call_cli(ctx, api, api.mcp_list)
    except SbxError as error:
        raise _cli_failure(error, failure_code, what) from error
    names: set[str] = set()
    for item in items:
        if isinstance(item, dict):
            name = item.get("name")
            if isinstance(name, str) and name:
                names.add(name)
    return names


def _is_sandbox_not_found(error: SbxError) -> bool:
    if error.body.code == "sandbox.not_found":
        return True
    if any(detail.code == "cli.sandbox_not_found.cause" for detail in error.body.details):
        return True
    lowered = error.raw.lower()
    return "sandbox" in lowered and "not found" in lowered


def _sandbox_not_found(name: str, error: SbxError) -> CodeError:
    body = error.body
    return CodeError(
        ErrorBody(
            code="sandbox.not_found",
            params={"name": name},
            technical=body.technical or f"sandbox {name} not found",
            details=list(body.details),
            hints=list(body.hints),
            output=body.output,
        )
    )


def _not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code=NOT_FOUND_CODE,
            params={"name": name},
            technical=f"MCP server {name} is not registered",
        )
    )


def _verify_failure(code: str, technical: str) -> CodeError:
    """Сверка не подтвердила результат команды, завершившейся с кодом 0."""
    return CodeError(
        ErrorBody(
            code=code,
            params={"exitCode": 0},
            technical=technical,
        )
    )


async def run_add(ctx: OperationContext, service: McpService, body: McpServerBody) -> None:
    """``mcp.add``: проверка тела → ``mcp add … --skip-auth`` → сервер в списке."""
    api = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _step_title("check"), StepStatus.RUNNING)
    try:
        validate_body(body)
    except CodeError:
        ctx.step("check", _step_title("check"), StepStatus.FAILED)
        raise
    transport = "url" if body.url else "command"
    await ctx.log(f"validated MCP server registration {body.name} ({transport})")
    ctx.step(
        "check",
        _step_title("check"),
        StepStatus.SUCCEEDED,
        detail={"name": body.name, "transport": transport},
    )

    await checkpoint(ctx)
    ctx.step("command", _step_title("command"), StepStatus.RUNNING)
    await ctx.log(f"command: sbx mcp add {body.name}")
    args = mcp_add_args(body)
    try:
        output = await call_cli(ctx, api, api.mcp_add, args)
    except SbxError as error:
        ctx.step("command", _step_title("command"), StepStatus.FAILED)
        raise _cli_failure(error, ADD_FAILED_CODE, "mcp add") from error
    except CodeError:
        ctx.step("command", _step_title("command"), StepStatus.FAILED)
        raise
    await _log_output(ctx, output)
    ctx.step("command", _step_title("command"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("verify", _step_title("verify"), StepStatus.RUNNING)
    try:
        names = await _list_names(ctx, api, failure_code=ADD_FAILED_CODE, what="mcp ls")
    except CodeError:
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED)
        raise
    if body.name not in names:
        await ctx.log(f"MCP server {body.name} is not listed after add", level=LogLevel.ERROR)
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED)
        raise _verify_failure(
            ADD_FAILED_CODE,
            f"MCP server {body.name} is not listed after mcp add",
        )
    await ctx.log(f"verified: MCP server {body.name} is registered")
    ctx.step("verify", _step_title("verify"), StepStatus.SUCCEEDED)


async def run_remove(ctx: OperationContext, service: McpService, name: str) -> None:
    """``mcp.remove``: сервер в списке → ``mcp rm NAME --force`` → сервера нет."""
    api = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _step_title("check"), StepStatus.RUNNING)
    try:
        names = await _list_names(ctx, api, failure_code=REMOVE_FAILED_CODE, what="mcp ls")
    except CodeError:
        ctx.step("check", _step_title("check"), StepStatus.FAILED)
        raise
    if name not in names:
        await ctx.log(f"MCP server {name} is not registered", level=LogLevel.ERROR)
        ctx.step("check", _step_title("check"), StepStatus.FAILED)
        raise _not_found(name)
    ctx.step("check", _step_title("check"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("command", _step_title("command"), StepStatus.RUNNING)
    await ctx.log(f"command: sbx mcp rm {name} --force")
    try:
        output = await call_cli(ctx, api, api.mcp_remove, name)
    except SbxError as error:
        ctx.step("command", _step_title("command"), StepStatus.FAILED)
        raise _cli_failure(error, REMOVE_FAILED_CODE, "mcp rm") from error
    except CodeError:
        ctx.step("command", _step_title("command"), StepStatus.FAILED)
        raise
    await _log_output(ctx, output)
    ctx.step("command", _step_title("command"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("verify", _step_title("verify"), StepStatus.RUNNING)
    try:
        remaining = await _list_names(ctx, api, failure_code=REMOVE_FAILED_CODE, what="mcp ls")
    except CodeError:
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED)
        raise
    if name in remaining:
        await ctx.log(f"MCP server {name} is still listed after removal", level=LogLevel.ERROR)
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED)
        raise _verify_failure(
            REMOVE_FAILED_CODE,
            f"MCP server {name} is still listed after mcp rm",
        )
    await ctx.log(f"verified: MCP server {name} is removed")
    ctx.step("verify", _step_title("verify"), StepStatus.SUCCEEDED)


async def _run_sandbox_command(
    ctx: OperationContext,
    service: McpService,
    name: str,
    sandbox: str,
    *,
    loading: bool,
) -> None:
    api = service.require_client()
    failure_code = LOAD_FAILED_CODE if loading else UNLOAD_FAILED_CODE
    await checkpoint(ctx)
    ctx.step("check", _step_title("check"), StepStatus.RUNNING)
    try:
        names = await _list_names(ctx, api, failure_code=failure_code, what="mcp ls")
    except CodeError:
        ctx.step("check", _step_title("check"), StepStatus.FAILED)
        raise
    if name not in names:
        await ctx.log(f"MCP server {name} is not registered", level=LogLevel.ERROR)
        ctx.step("check", _step_title("check"), StepStatus.FAILED)
        raise _not_found(name)
    try:
        info = await call_cli(ctx, api, api.inspect, sandbox)
    except SbxError as error:
        ctx.step("check", _step_title("check"), StepStatus.FAILED, detail={"found": False})
        if _is_sandbox_not_found(error):
            raise _sandbox_not_found(sandbox, error) from error
        raise _cli_failure(error, failure_code, "inspect") from error
    except CodeError:
        ctx.step("check", _step_title("check"), StepStatus.FAILED)
        raise
    if not loading and info.state != "running":
        await ctx.log(f"sandbox {sandbox} is not running: {info.state}", level=LogLevel.ERROR)
        ctx.step(
            "check",
            _step_title("check"),
            StepStatus.FAILED,
            detail={"state": info.state},
        )
        raise CodeError(
            ErrorBody(
                code=SANDBOX_NOT_RUNNING_CODE,
                params={"name": sandbox, "state": info.state},
                technical=f"sandbox {sandbox} is not running: {info.state}",
            )
        )
    ctx.step("check", _step_title("check"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("command", _step_title("command"), StepStatus.RUNNING)
    if loading:
        await ctx.log(f"command: sbx mcp load {name} --sandbox {sandbox}")
        try:
            output = await call_cli(ctx, api, api.mcp_load, name, sandbox)
        except SbxError as error:
            ctx.step("command", _step_title("command"), StepStatus.FAILED)
            raise _cli_failure(error, failure_code, "mcp load") from error
        except CodeError:
            ctx.step("command", _step_title("command"), StepStatus.FAILED)
            raise
    else:
        await ctx.log(f"command: sbx mcp unload {name} --sandbox {sandbox}")
        try:
            output = await call_cli(ctx, api, api.mcp_unload, name, sandbox)
        except SbxError as error:
            ctx.step("command", _step_title("command"), StepStatus.FAILED)
            raise _cli_failure(error, failure_code, "mcp unload") from error
        except CodeError:
            ctx.step("command", _step_title("command"), StepStatus.FAILED)
            raise
    await _log_output(ctx, output)
    ctx.step("command", _step_title("command"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("verify", _step_title("verify"), StepStatus.RUNNING)
    try:
        info = await call_cli(ctx, api, api.inspect, sandbox)
    except SbxError as error:
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED)
        if _is_sandbox_not_found(error):
            raise _sandbox_not_found(sandbox, error) from error
        raise _cli_failure(error, failure_code, "inspect") from error
    except CodeError:
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED)
        raise
    present = name in list(info.mcp_servers)
    if loading and not present:
        await ctx.log(
            f"MCP server {name} is not loaded into sandbox {sandbox}",
            level=LogLevel.ERROR,
        )
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED)
        raise _verify_failure(
            LOAD_FAILED_CODE,
            f"MCP server {name} is not in mcp_servers of sandbox {sandbox} after mcp load",
        )
    if not loading and present:
        await ctx.log(
            f"MCP server {name} is still loaded into sandbox {sandbox}",
            level=LogLevel.ERROR,
        )
        ctx.step("verify", _step_title("verify"), StepStatus.FAILED)
        raise _verify_failure(
            UNLOAD_FAILED_CODE,
            f"MCP server {name} is still in mcp_servers of sandbox {sandbox} after mcp unload",
        )
    if loading:
        await ctx.log(f"verified: MCP server {name} is loaded into sandbox {sandbox}")
    else:
        await ctx.log(f"verified: MCP server {name} is unloaded from sandbox {sandbox}")
    ctx.step("verify", _step_title("verify"), StepStatus.SUCCEEDED)


async def run_load(ctx: OperationContext, service: McpService, name: str, sandbox: str) -> None:
    """``mcp.load``: сервер и песочница есть → ``mcp load`` → имя в ``mcp_servers``."""
    await _run_sandbox_command(ctx, service, name, sandbox, loading=True)


async def run_unload(ctx: OperationContext, service: McpService, name: str, sandbox: str) -> None:
    """``mcp.unload``: сервер есть, песочница работает → ``mcp unload`` → имени нет."""
    await _run_sandbox_command(ctx, service, name, sandbox, loading=False)


__all__ = ["OUTPUT_LOG_LIMIT", "run_add", "run_load", "run_remove", "run_unload"]
