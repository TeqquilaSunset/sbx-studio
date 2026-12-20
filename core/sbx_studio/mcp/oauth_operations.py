"""Обработчики операций авторизации MCP-серверов (FR-MCP-03, T-3.7.7).

Функции вызываются движком операций из ``mcp.service.McpOAuthService``; служба
передаётся аргументом (импорт типа — только для проверки типов, циклов нет).
Операция ``mcp.auth`` ведёт ``sbx mcp auth`` в псевдотерминале по образцу
``environment/service_secrets.py::run_service_oauth``: шаги ``start`` → ``wait``
→ ``verify``; ссылка входа — в ``detail.url`` шага ``start`` и одной строкой в
журнале; вывод терминала в журнал не пишется. Исходы сеанса: таймаут и
ненулевой код выхода — ``mcp.auth_failed`` с ``reason``, отмена — ``sbx.cancelled``
(или прерывание операции, если отмену запросил пользователь).

Операция ``mcp.auth_remove``: проверка списка серверов, ``sbx mcp auth rm NAME
--force`` с текстом вывода в журнал, сверка статуса (не ``authorized``). Демо-отказ
``sbx.demo_no_record`` доходит как есть — как у меняющих команд ключей.
"""

from __future__ import annotations

import asyncio
import contextlib
import threading
from collections.abc import Callable, Mapping, Sequence
from typing import TYPE_CHECKING, Any, Protocol, cast

from pydantic import JsonValue

from sbx_studio.mcp.oauth import OAUTH_TIMEOUT_S, McpOauthOutcome, McpOauthSource
from sbx_studio.mcp.service import (
    AUTH_FAILED_CODE,
    AUTH_REMOVE_FAILED_CODE,
    AUTH_STATUSES,
    AUTH_STEP_TITLES,
    NOT_FOUND_CODE,
    STEP_TITLES,
    McpAuthStatus,
    McpAuthStatusView,
)
from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.mcp_oauth import mcp_auth_args
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

if TYPE_CHECKING:
    from sbx_studio.mcp.service import McpOAuthService
    from sbx_studio.ops.engine import OperationContext

#: Как часто обработчик проверяет появление ссылки и отмену во время ожидания.
AUTH_POLL_S = 0.2


def _step_title(titles: Mapping[str, str], step_id: str) -> Localized:
    return Localized(code=titles[step_id])


def auth_failed_error(reason: str, *, technical: str = "") -> CodeError:
    """Кодированная ошибка ``mcp.auth_failed``; текст интерфейса — по ``reason``."""
    return CodeError(
        ErrorBody(
            code=AUTH_FAILED_CODE,
            params={"reason": reason},
            technical=technical,
        )
    )


def _string_list(value: object) -> list[str]:
    if isinstance(value, str):
        return [part for part in value.replace(",", " ").split() if part]
    if isinstance(value, (list, tuple)):
        return [item for item in value if isinstance(item, str) and item]
    return []


def _optional_text(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


def auth_status_view(payload: Mapping[str, Any]) -> McpAuthStatusView:
    """Ответ адаптера — модель состояния авторизации; неизвестный статус — ``unknown``."""
    raw = payload.get("status")
    status: McpAuthStatus = "unknown"
    if isinstance(raw, str) and raw in AUTH_STATUSES:
        status = cast(McpAuthStatus, raw)
    return McpAuthStatusView(
        status=status,
        scopes_granted=_string_list(payload.get("scopes_granted")),
        scopes_requested=_string_list(payload.get("scopes_requested")),
        scopes_supported=_string_list(payload.get("scopes_supported")),
        next_step=_optional_text(payload.get("next_step")),
    )


class _McpListApi(Protocol):
    """Список регистраций адаптера (метод ``McpApi`` смеси команд MCP)."""

    def mcp_list(self) -> object: ...


def listed_servers(client: SbxApi) -> object:
    """Список серверов из клиента (``mcp ls --json``); ответ разбирается толерантно."""
    return cast(_McpListApi, client).mcp_list()


def server_names(listing: object) -> set[str]:
    """Имена серверов из ответа списка: модели со свойством ``name`` или словари."""
    items: object = listing
    if isinstance(listing, Mapping):
        items = listing.get("servers", [])
    elif not isinstance(listing, (list, tuple)):
        items = getattr(listing, "servers", [])
    names: set[str] = set()
    if isinstance(items, (list, tuple)):
        for item in items:
            name = item.get("name") if isinstance(item, Mapping) else getattr(item, "name", None)
            if isinstance(name, str) and name:
                names.add(name)
    return names


def require_registered_server(client: SbxApi, name: str) -> None:
    """Проверяет, что сервер есть в списке регистраций; иначе — ``mcp.not_found``."""
    if name in server_names(listed_servers(client)):
        return
    raise CodeError(
        ErrorBody(
            code=NOT_FOUND_CODE,
            params={"name": name},
            technical=f"mcp server {name} is not listed by sbx",
        )
    )


def _ignore_output(chunk: str) -> None:
    del chunk


async def _publish_url(
    ctx: OperationContext,
    start_title: Localized,
    wait_title: Localized,
    url: str,
) -> None:
    """Ссылка входа найдена: шаг ``start`` закрывается с ``detail.url``, ждём вход."""
    await ctx.log(f"authorization url: {url}")
    ctx.step("start", start_title, StepStatus.SUCCEEDED, detail={"url": url})
    ctx.step("wait", wait_title, StepStatus.RUNNING)


def _fail_open_step(
    ctx: OperationContext,
    wait_started: bool,
    start_title: Localized,
    wait_title: Localized,
) -> None:
    if wait_started:
        ctx.step("wait", wait_title, StepStatus.FAILED)
    else:
        ctx.step("start", start_title, StepStatus.FAILED)


def _cancelled_error(name: str, scopes: list[str], no_scope: bool) -> SbxError:
    args = mcp_auth_args(name, scopes, no_scope)
    return SbxError(
        "sbx.cancelled",
        {"args": cast(JsonValue, list(args))},
        f"mcp auth for {name} was cancelled",
    )


async def _drain(task: asyncio.Task[McpOauthOutcome]) -> None:
    """Дожидается потока сеанса после отмены; ошибки отмены не роняют операцию."""
    with contextlib.suppress(asyncio.CancelledError, CodeError):
        await task


async def _verify_authorized(
    ctx: OperationContext,
    client: SbxApi,
    name: str,
    verify_title: Localized,
) -> None:
    await checkpoint(ctx)
    ctx.step("verify", verify_title, StepStatus.RUNNING)
    try:
        payload = await call_cli(ctx, client, client.mcp_auth_status, name)
    except SbxError:
        ctx.step("verify", verify_title, StepStatus.FAILED)
        raise
    status = auth_status_view(payload).status if payload is not None else "unknown"
    if status != "authorized":
        await ctx.log(
            f"mcp server {name} is not authorized after oauth: status is {status}",
            level=LogLevel.ERROR,
        )
        ctx.step("verify", verify_title, StepStatus.FAILED)
        raise auth_failed_error(
            "not authorized",
            technical=f"mcp auth status for {name} is {status!r} after oauth",
        )
    await ctx.log(f"verified: mcp server {name} is authorized")
    ctx.step("verify", verify_title, StepStatus.SUCCEEDED)


async def run_mcp_auth(
    ctx: OperationContext,
    service: McpOAuthService,
    *,
    name: str,
    scopes: Sequence[str],
    no_scope: bool,
) -> None:
    """OAuth в псевдотерминале: ссылка в шаге ``start``, ожидание и сверка статуса."""
    client = service.require_client()
    source = service.oauth_source
    start_title = _step_title(AUTH_STEP_TITLES, "start")
    wait_title = _step_title(AUTH_STEP_TITLES, "wait")
    verify_title = _step_title(AUTH_STEP_TITLES, "verify")
    scope_list = list(scopes)

    await checkpoint(ctx)
    ctx.step("start", start_title, StepStatus.RUNNING)
    if source is None:
        await ctx.log("no pty source is configured for MCP OAuth", level=LogLevel.ERROR)
        ctx.step("start", start_title, StepStatus.FAILED)
        raise auth_failed_error("launch", technical="no pty source is configured for MCP OAuth")

    abort = threading.Event()
    url_holder: list[str] = []
    task: asyncio.Task[McpOauthOutcome] = asyncio.ensure_future(
        asyncio.to_thread(
            _run_source,
            source,
            name,
            scope_list,
            no_scope,
            timeout=OAUTH_TIMEOUT_S,
            cancel=abort,
            on_url=url_holder.append,
        )
    )
    waiter: asyncio.Task[bool] = asyncio.ensure_future(ctx.cancel.wait())
    wait_started = False
    try:
        while not task.done():
            done, _ = await asyncio.wait(
                {task, waiter}, timeout=AUTH_POLL_S, return_when=asyncio.FIRST_COMPLETED
            )
            if waiter in done and task not in done:
                # Отмена операции: Ctrl+C в сеансе и закрытие без сирот (10.5.5).
                abort.set()
                await _drain(task)
                raise asyncio.CancelledError
            if not wait_started and url_holder:
                await _publish_url(ctx, start_title, wait_title, url_holder[0])
                wait_started = True
        try:
            outcome = task.result()
        except CodeError:
            _fail_open_step(ctx, wait_started, start_title, wait_title)
            raise
        if not wait_started and url_holder:
            await _publish_url(ctx, start_title, wait_title, url_holder[0])
            wait_started = True
        if outcome.reason == "cancelled":
            if ctx.cancel.is_set():
                raise asyncio.CancelledError
            _fail_open_step(ctx, wait_started, start_title, wait_title)
            raise _cancelled_error(name, scope_list, no_scope)
        if outcome.reason == "timeout":
            _fail_open_step(ctx, wait_started, start_title, wait_title)
            raise auth_failed_error("timeout", technical="mcp auth timed out after 5 minutes")
        if outcome.exit_code not in (0, None):
            await ctx.log(
                f"mcp auth for {name} exited with code {outcome.exit_code!r}",
                level=LogLevel.ERROR,
            )
            _fail_open_step(ctx, wait_started, start_title, wait_title)
            raise auth_failed_error(
                f"exit {outcome.exit_code}",
                technical=f"mcp auth for {name} exited with code {outcome.exit_code!r}",
            )
        if not wait_started:
            # Сеанс прошёл без ссылки (например, вход уже был): запуск удавался.
            ctx.step("start", start_title, StepStatus.SUCCEEDED)
            ctx.step("wait", wait_title, StepStatus.RUNNING)
    finally:
        waiter.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await waiter

    ctx.step("wait", wait_title, StepStatus.SUCCEEDED)
    await _verify_authorized(ctx, client, name, verify_title)


def _run_source(
    source: McpOauthSource,
    name: str,
    scopes: list[str],
    no_scope: bool,
    *,
    timeout: float,
    cancel: threading.Event,
    on_url: Callable[[str], None],
) -> McpOauthOutcome:
    """Сеанс источника в потоке: вывод терминала наружу не передаётся."""
    return source.run(
        name,
        scopes,
        no_scope,
        timeout=timeout,
        on_output=_ignore_output,
        on_url=on_url,
        cancel=cancel,
    )


async def run_mcp_remove(
    ctx: OperationContext,
    service: McpOAuthService,
    *,
    name: str,
) -> None:
    """Удаление сохранённой авторизации: список, команда, сверка статуса."""
    client = service.require_client()
    check_title = _step_title(STEP_TITLES, "check")
    command_title = _step_title(STEP_TITLES, "command")
    verify_title = _step_title(STEP_TITLES, "verify")

    await checkpoint(ctx)
    ctx.step("check", check_title, StepStatus.RUNNING)
    try:
        listing = await asyncio.to_thread(listed_servers, client)
    except SbxError:
        ctx.step("check", check_title, StepStatus.FAILED)
        raise
    if name not in server_names(listing):
        await ctx.log(f"mcp server {name} is not registered", level=LogLevel.ERROR)
        ctx.step("check", check_title, StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code=NOT_FOUND_CODE,
                params={"name": name},
                technical=f"mcp server {name} is not listed by sbx",
            )
        )
    ctx.step("check", check_title, StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("command", command_title, StepStatus.RUNNING)
    await ctx.log(f"command: sbx mcp auth rm {name} --force")
    try:
        output = await call_cli(ctx, client, client.mcp_auth_remove, name)
    except SbxError as error:
        ctx.step("command", command_title, StepStatus.FAILED)
        if error.body.code == "sbx.demo_no_record":
            # Демо-отказ виден как есть — как у меняющих команд ключей.
            raise
        raise CodeError(
            ErrorBody(
                code=AUTH_REMOVE_FAILED_CODE,
                params={"exitCode": error.exit_code},
                output=error.body.output,
                technical=f"mcp auth rm {name} failed: {error.body.technical}",
            )
        ) from error
    lines = output.splitlines()
    if lines:
        for line in lines:
            await ctx.log(line)
    else:
        await ctx.log("(no output)", level=LogLevel.DEBUG)
    ctx.step("command", command_title, StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("verify", verify_title, StepStatus.RUNNING)
    try:
        payload = await call_cli(ctx, client, client.mcp_auth_status, name)
    except SbxError as error:
        ctx.step("verify", verify_title, StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code=AUTH_REMOVE_FAILED_CODE,
                params={"exitCode": error.exit_code},
                output=error.body.output,
                technical=f"mcp auth status after rm failed: {error.body.technical}",
            )
        ) from error
    status = auth_status_view(payload).status if payload is not None else "unknown"
    if status == "authorized":
        await ctx.log(f"mcp server {name} is still authorized after removal", level=LogLevel.ERROR)
        ctx.step("verify", verify_title, StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code=AUTH_REMOVE_FAILED_CODE,
                technical=f"mcp auth status for {name} is still authorized after rm",
            )
        )
    await ctx.log(f"verified: mcp server {name} is not authorized (status {status})")
    ctx.step("verify", verify_title, StepStatus.SUCCEEDED)


__all__ = [
    "AUTH_POLL_S",
    "auth_failed_error",
    "auth_status_view",
    "listed_servers",
    "require_registered_server",
    "run_mcp_auth",
    "run_mcp_remove",
    "server_names",
]
