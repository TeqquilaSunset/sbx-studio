"""Обработчики операций импорта ключей (FR-SEC-06, FR-SEC-08, T-3.8.4, T-3.8.5).

Два вида импорта — тип операции один (``secret.import``), заголовок разный:
выбранные переменные окружения хоста (``op.secret.import_env``) и пакетная
настройка из файла (``op.secret.import``). Шаги — ``check`` → ``set`` →
``verify``; в ``detail`` шага ``verify`` — ``{written, failed, skipped}``.
Полный сбой (не записано ни одного, есть сбои) — ``secret.import_failed``;
частичный сбой операцию не ломает: числа уходят в ``detail``.

Значения из окружения и из файла живут в памяти и регистрируются в фильтре
сокрытия (``ctx.secret``) до первой строки журнала (NFR-SEC-07).
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from sbx_studio.environment.secret_sources import (
    IMPORT_FAILED_CODE,
    ImportEntry,
    apply_import_statuses,
    require_import_entries,
)
from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.commands.secrets import (
    CustomSecretSpec,
    ServiceSecretSpec,
    scope_matches,
    service_is_stored,
)
from sbx_studio.sbx.models import CustomSecretInfo, SecretsList
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.sbx.service_catalog import find_service
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized, Params

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sbx_studio.environment.operations import SecretService
    from sbx_studio.ops.engine import OperationContext


def import_step_title(step_id: str) -> Localized:
    """Коды шагов импорта — те же, что у ``secret.set`` (контракт 10.54)."""
    titles: dict[str, str] = {
        "check": "step.secret.check",
        "set": "step.secret.set",
        "verify": "step.secret.verify",
    }
    return Localized(code=titles[step_id])


def import_failed_error(written: int, failed: int) -> CodeError:
    """Полный сбой импорта: ни одной записи не записано, есть сбои."""
    return CodeError(
        ErrorBody(
            code=IMPORT_FAILED_CODE,
            params={"written": written, "failed": failed},
            technical=f"import wrote nothing: {written} written, {failed} failed",
        )
    )


def _match_entry(item: CustomSecretInfo, entry: ImportEntry) -> bool:
    """Запись списка — та же переменная в глобальной области с теми же хостами."""
    return (
        item.env == entry.env
        and scope_matches(item.scope, None)
        and frozenset(item.targets) == frozenset(entry.hosts)
    )


async def run_import_env(
    ctx: OperationContext,
    service: SecretService,
    *,
    items: Sequence[tuple[str, str]],
    force: bool,
) -> None:
    """Импортирует выбранные переменные окружения в ключи сервисов."""
    client = service.require_client()
    environ = service.environ

    await checkpoint(ctx)
    ctx.step("check", import_step_title("check"), StepStatus.RUNNING)
    for service_name, env_name in items:
        if find_service(service_name) is None:
            await ctx.log(f"unknown service: {service_name}", level=LogLevel.ERROR)
            ctx.step("check", import_step_title("check"), StepStatus.FAILED)
            raise CodeError(
                ErrorBody(
                    code="secret.service_unknown",
                    params={"service": service_name},
                    technical=f"service {service_name} is not a built-in sbx service",
                )
            )
        if env_name not in environ:
            await ctx.log(f"environment variable {env_name} is not set", level=LogLevel.ERROR)
            ctx.step("check", import_step_title("check"), StepStatus.FAILED)
            raise CodeError(
                ErrorBody(
                    code="secret.source_unavailable",
                    params={"name": env_name},
                    technical=f"environment variable {env_name!r} is not set",
                )
            )
    ctx.step(
        "check", import_step_title("check"), StepStatus.SUCCEEDED, detail={"items": len(items)}
    )

    await checkpoint(ctx)
    ctx.step("set", import_step_title("set"), StepStatus.RUNNING)
    listing = await call_cli(ctx, client, client.list_secrets, None)
    stored_now = {
        item.name for item in listing.secrets if item.type == "service"
    }  # снимок на начало записи; удачные попытки пополняют его без новых вызовов CLI
    attempted: list[str] = []
    skipped = 0
    for service_name, env_name in items:
        if not force and service_name in stored_now:
            # Ключ уже записан, замены не просили: запись пропускается.
            skipped += 1
            await ctx.log(f"service key for {service_name} is already stored, skipped")
            continue
        value = environ[env_name]
        # Значение регистрируется до любых записей в журнал (NFR-SEC-07).
        ctx.secret(value)
        attempted.append(service_name)
        spec = ServiceSecretSpec(service=service_name, force=force)
        try:
            await call_cli(ctx, client, client.set_service_secret, spec, value)
        except SbxError as error:
            await ctx.log(
                f"failed to write service key for {service_name}: {error.body.code}",
                level=LogLevel.ERROR,
            )
        else:
            stored_now.add(service_name)
    ctx.step("set", import_step_title("set"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("verify", import_step_title("verify"), StepStatus.RUNNING)
    fresh = await call_cli(ctx, client, client.list_secrets, None)
    written = sum(1 for name in attempted if service_is_stored(fresh, name, None))
    failed = len(attempted) - written
    detail: Params = {"written": written, "failed": failed, "skipped": skipped}
    if written == 0 and failed > 0:
        ctx.step("verify", import_step_title("verify"), StepStatus.FAILED, detail=detail)
        raise import_failed_error(written, failed)
    await ctx.log(f"import finished: {written} written, {failed} failed, {skipped} skipped")
    ctx.step("verify", import_step_title("verify"), StepStatus.SUCCEEDED, detail=detail)


async def run_import_file(
    ctx: OperationContext,
    service: SecretService,
    *,
    content: str,
    entries: Sequence[int],
    stop_on_error: bool,
) -> None:
    """Пакетная настройка из файла: только выбранные записи со статусом new/update."""
    client = service.require_client()

    await checkpoint(ctx)
    ctx.step("check", import_step_title("check"), StepStatus.RUNNING)
    parsed = require_import_entries(content)  # пустой файл — secret.import_invalid
    listing = await call_cli(ctx, client, client.list_secrets, None)
    planned = apply_import_statuses(parsed, listing.custom_secrets)
    selected = [entry for entry in planned if entry.index in set(entries)]
    importable = [entry for entry in selected if entry.status in ("new", "update")]
    skipped = len(selected) - len(importable)
    ctx.step(
        "check",
        import_step_title("check"),
        StepStatus.SUCCEEDED,
        detail={"selected": len(selected), "importable": len(importable)},
    )

    await checkpoint(ctx)
    ctx.step("set", import_step_title("set"), StepStatus.RUNNING)
    attempted: list[ImportEntry] = []
    for entry in importable:
        # Значение из файла живёт в памяти и скрывается до первой строки журнала.
        ctx.secret(entry.value)
        attempted.append(entry)
        spec = CustomSecretSpec(hosts=entry.hosts, env=entry.env)
        try:
            await call_cli(ctx, client, client.set_custom_secret, spec, entry.value)
        except SbxError as error:
            await ctx.log(
                f"failed to write custom secret for {entry.env}: {error.body.code}",
                level=LogLevel.ERROR,
            )
            if stop_on_error:
                skipped += len(importable) - len(attempted)
                break
    ctx.step("set", import_step_title("set"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("verify", import_step_title("verify"), StepStatus.RUNNING)
    fresh = await call_cli(ctx, client, client.list_secrets, None)
    written = sum(1 for entry in attempted if _stored_entry(fresh, entry))
    failed = len(attempted) - written
    detail: Params = {"written": written, "failed": failed, "skipped": skipped}
    if written == 0 and failed > 0:
        ctx.step("verify", import_step_title("verify"), StepStatus.FAILED, detail=detail)
        raise import_failed_error(written, failed)
    await ctx.log(f"import finished: {written} written, {failed} failed, {skipped} skipped")
    ctx.step("verify", import_step_title("verify"), StepStatus.SUCCEEDED, detail=detail)


def _stored_entry(listing: SecretsList, entry: ImportEntry) -> bool:
    """Запись файла появилась в свежем списке (глобальная область)."""
    return any(_match_entry(item, entry) for item in listing.custom_secrets)


__all__ = ["import_failed_error", "import_step_title", "run_import_env", "run_import_file"]
