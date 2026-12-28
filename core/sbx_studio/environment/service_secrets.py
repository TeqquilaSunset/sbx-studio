"""Обработчики операций сервисных ключей и OAuth (FR-SEC-07, T-3.8.3).

Функции вызываются движком операций из ``environment.operations.SecretService``;
служба передаётся аргументом (импорт типа — только для проверки типов, циклов
нет). Значение сервисного ключа живёт в одноразовом носителе обработчика до
конца операции и регистрируется в фильтре сокрытия до первой строки журнала;
в шагах, параметрах и журнале его нет (NFR-SEC-07).

Шаги записи сервисного ключа — ``check`` → ``set`` → ``verify``; OAuth —
``start`` → ``wait`` → ``verify``. Вывод OAuth-терминала в журнал не пишется:
в нём бывают коды подтверждения и адреса страниц аккаунта.
"""

from __future__ import annotations

import asyncio
import contextlib
import threading
from typing import TYPE_CHECKING

from sbx_studio.environment.secret_oauth import (
    OAUTH_REASON_EXIT,
    OAUTH_REASON_LAUNCH,
    OAUTH_REASON_NOT_STORED,
    OauthCancelled,
    oauth_failed_error,
)
from sbx_studio.environment.secret_oauth import run_service_oauth as run_oauth_session
from sbx_studio.environment.secret_sources import (
    OAUTH_STEP_TITLES,
    SERVICE_EXISTS_CODE,
    SERVICE_SET_FAILED_CODE,
    SERVICE_UNKNOWN_CODE,
    SET_SERVICE_TITLE_CODE,
)
from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.commands.secrets import service_is_stored
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.sbx.service_catalog import find_service
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

if TYPE_CHECKING:
    from collections.abc import Awaitable

    from sbx_studio.environment.operations import SecretService
    from sbx_studio.ops.engine import OperationContext
    from sbx_studio.sbx.commands.secrets import ServiceSecretSpec

_STEP_TITLES: dict[str, str] = {
    "check": "step.secret.check",
    "set": "step.secret.set",
    "verify": "step.secret.verify",
}

#: Как часто обработчик OAuth перепроверяет появление ссылки и отмену.
OAUTH_POLL_S = 0.25


def service_step_title(step_id: str) -> Localized:
    """Код заголовка шага записи: те же, что у пользовательского ключа."""
    return Localized(code=_STEP_TITLES[step_id])


def oauth_step_title(step_id: str) -> Localized:
    """Код заголовка шага OAuth из каталога источников."""
    return Localized(code=OAUTH_STEP_TITLES[step_id])


def service_title(service_name: str) -> Localized:
    """Заголовок операции записи сервисного ключа."""
    return Localized(code=SET_SERVICE_TITLE_CODE, params={"service": service_name})


async def run_service_set(
    ctx: OperationContext,
    service: SecretService,
    *,
    spec: ServiceSecretSpec,
    value: str | None,
) -> None:
    """Записывает сервисный ключ: проверка списка, вызов CLI, сверка списка."""
    client = service.require_client()
    # Значение регистрируется до любых записей в журнал (NFR-SEC-07).
    if value is not None:
        ctx.secret(value)

    await checkpoint(ctx)
    ctx.step("check", service_step_title("check"), StepStatus.RUNNING)
    if find_service(spec.service) is None:
        await ctx.log(f"unknown service: {spec.service}", level=LogLevel.ERROR)
        ctx.step("check", service_step_title("check"), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code=SERVICE_UNKNOWN_CODE,
                params={"service": spec.service},
                technical=f"service {spec.service} is not a built-in sbx service",
            )
        )
    try:
        listing = await call_cli(ctx, client, client.list_secrets, spec.sandbox)
    except SbxError:
        ctx.step("check", service_step_title("check"), StepStatus.FAILED)
        raise
    stored = service_is_stored(listing, spec.service, spec.sandbox)
    if stored and not spec.force:
        await ctx.log(f"service key for {spec.service} is already stored", level=LogLevel.ERROR)
        ctx.step("check", service_step_title("check"), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code=SERVICE_EXISTS_CODE,
                params={"service": spec.service},
                technical=f"service key for {spec.service} is already stored",
            )
        )
    ctx.step("check", service_step_title("check"), StepStatus.SUCCEEDED, detail={"stored": stored})

    await checkpoint(ctx)
    ctx.step("set", service_step_title("set"), StepStatus.RUNNING)
    try:
        await call_cli(ctx, client, client.set_service_secret, spec, value)
    except SbxError:
        ctx.step("set", service_step_title("set"), StepStatus.FAILED)
        raise
    ctx.step("set", service_step_title("set"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("verify", service_step_title("verify"), StepStatus.RUNNING)
    try:
        fresh = await call_cli(ctx, client, client.list_secrets, spec.sandbox)
    except SbxError:
        ctx.step("verify", service_step_title("verify"), StepStatus.FAILED)
        raise
    if not service_is_stored(fresh, spec.service, spec.sandbox):
        await ctx.log(
            f"service key for {spec.service} was not found after writing", level=LogLevel.ERROR
        )
        ctx.step("verify", service_step_title("verify"), StepStatus.FAILED)
        raise CodeError(
            ErrorBody(
                code=SERVICE_SET_FAILED_CODE,
                params={"service": spec.service},
                technical=f"service key for {spec.service} is missing from sbx secret ls",
            )
        )
    await ctx.log(f"verified: service key for {spec.service} is stored")
    ctx.step("verify", service_step_title("verify"), StepStatus.SUCCEEDED)


async def run_service_oauth(
    ctx: OperationContext,
    service: SecretService,
    *,
    name: str,
) -> None:
    """OAuth в псевдотерминале: ссылка в шаге ``start``, ключ сверяется списком."""
    client = service.require_client()
    source = service.oauth_source
    start_title = oauth_step_title("start")
    wait_title = oauth_step_title("wait")
    verify_title = oauth_step_title("verify")

    await checkpoint(ctx)
    ctx.step("start", start_title, StepStatus.RUNNING)
    if source is None:
        await ctx.log("no pty source is configured for OAuth", level=LogLevel.ERROR)
        ctx.step("start", start_title, StepStatus.FAILED)
        raise oauth_failed_error(
            OAUTH_REASON_LAUNCH, technical="no pty source is configured for OAuth"
        )

    abort = threading.Event()
    url_holder: list[str] = []
    task = asyncio.ensure_future(
        asyncio.to_thread(
            run_oauth_session,
            source,
            service=name,
            cancel=abort,
            on_url=url_holder.append,
        )
    )
    waiter = asyncio.ensure_future(ctx.cancel.wait())
    start_done = False
    try:
        while not task.done():
            done, _ = await asyncio.wait(
                {task, waiter}, timeout=OAUTH_POLL_S, return_when=asyncio.FIRST_COMPLETED
            )
            if waiter in done and task not in done:
                # Отмена операции: Ctrl+C в сеансе и закрытие без сирот (10.5.5).
                abort.set()
                await _drain(task)
                raise asyncio.CancelledError
            if not start_done and url_holder:
                # Ссылка найдена: шаг start перезаписывается с detail (10.54).
                start_done = True
                ctx.step("start", start_title, StepStatus.SUCCEEDED, detail={"url": url_holder[0]})
        if url_holder and not start_done:
            start_done = True
            ctx.step("start", start_title, StepStatus.SUCCEEDED, detail={"url": url_holder[0]})
        try:
            outcome = task.result()
        except OauthCancelled:
            if ctx.cancel.is_set():
                raise asyncio.CancelledError from None
            raise
        except SbxError:
            # Например, демо-отказ sbx.demo_no_record: причина — в шаге start.
            ctx.step("start", start_title, StepStatus.FAILED)
            raise
        if outcome.login_url is not None and not start_done:
            start_done = True
            ctx.step("start", start_title, StepStatus.SUCCEEDED, detail={"url": outcome.login_url})
        if not start_done:
            if outcome.exit_code not in (0, None):
                ctx.step("start", start_title, StepStatus.FAILED)
                raise _exit_error(name, outcome.exit_code)
            # Сеанс прошёл без ссылки (например, вход уже был): запуск удавался.
            ctx.step("start", start_title, StepStatus.SUCCEEDED)
    finally:
        waiter.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await waiter

    await checkpoint(ctx)
    ctx.step("wait", wait_title, StepStatus.RUNNING)
    if outcome.exit_code not in (0, None):
        await ctx.log(
            f"oauth for {name} exited with code {outcome.exit_code!r}", level=LogLevel.ERROR
        )
        ctx.step("wait", wait_title, StepStatus.FAILED)
        raise _exit_error(name, outcome.exit_code)
    ctx.step("wait", wait_title, StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("verify", verify_title, StepStatus.RUNNING)
    try:
        listing = await call_cli(ctx, client, client.list_secrets, None)
    except SbxError:
        ctx.step("verify", verify_title, StepStatus.FAILED)
        raise
    if not service_is_stored(listing, name, None):
        await ctx.log(f"service key for {name} was not found after oauth", level=LogLevel.ERROR)
        ctx.step("verify", verify_title, StepStatus.FAILED)
        raise oauth_failed_error(
            OAUTH_REASON_NOT_STORED,
            technical=f"service key for {name} is missing from sbx secret ls after oauth",
        )
    await ctx.log(f"verified: service key for {name} is stored")
    ctx.step("verify", verify_title, StepStatus.SUCCEEDED)


def _exit_error(name: str, exit_code: int | None) -> CodeError:
    """Неудача OAuth из-за кода выхода CLI; значения и вывод команды не попадают."""
    return oauth_failed_error(
        OAUTH_REASON_EXIT,
        {"exitCode": exit_code},
        technical=f"oauth for {name} exited with code {exit_code!r}",
    )


async def _drain(task: Awaitable[object]) -> None:
    """Дожидается потока сеанса после отмены; ошибки отмены не роняют операцию."""
    with contextlib.suppress(OauthCancelled, SbxError):
        await task


__all__ = [
    "oauth_step_title",
    "run_service_oauth",
    "run_service_set",
    "service_step_title",
    "service_title",
]
