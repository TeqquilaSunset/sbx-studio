"""Обработчики операций сертификатов песочницы: ``cert.install`` и ``cert.uninstall``.

Команды выполняются от root без оболочки (подводный камень 64): файл центра
передаётся стандартным вводом через ``tee``, затем ``update-ca-certificates``.
Остановленная песочница не поднимается: проверка состояния идёт через
``inspect``, а ``exec`` выполняется только для работающей. После смены
хранилища доверия сервер агента перезапускается: процесс читает хранилище
доверия при старте (общий помощник ``sandboxes/agent_server.py``); для образа
без сервера агента (агент ``shell``) шаг пропускается с причиной
``no_agent_server``.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sandboxes.agent_server import restart_agent_server
from sbx_studio.sbx.commands.sandboxes import certificate_file_name
from sbx_studio.sbx.models import SandboxInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

if TYPE_CHECKING:
    from sbx_studio.certificates.service import CertificateService
    from sbx_studio.sbx.client import SbxApi

#: Подробность ошибки CLI «песочницы нет» (``sbx/error_catalog.py``).
NOT_FOUND_DETAIL = "cli.sandbox_not_found.cause"

_STEP_TITLES: dict[str, str] = {
    "check": "step.cert.check",
    "install": "step.cert.install",
    "remove": "step.cert.remove",
    "verify": "step.cert.verify",
    "restart": "step.cert.restart",
}


def _title(step_id: str) -> Localized:
    return Localized(code=_STEP_TITLES[step_id])


def _is_not_found(error: SbxError) -> bool:
    if error.body.code == "sandbox.not_found":
        return True
    if any(detail.code == NOT_FOUND_DETAIL for detail in error.body.details):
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


def _verify_ok(output: str) -> bool:
    """``openssl verify`` печатает ``…: OK`` при успехе; иначе — ошибка проверки."""
    for line in output.splitlines():
        stripped = line.strip()
        if stripped == "OK" or stripped.endswith(": OK"):
            return True
    return False


async def _restart_after_trust_change(
    ctx: OperationContext,
    service: CertificateService,
    client: SbxApi,
    sandbox: str,
    info: SandboxInfo,
) -> None:
    """Перезапуск сервера агента после смены хранилища доверия."""
    ctx.step("restart", _title("restart"), StepStatus.RUNNING)
    try:
        templates = await call_cli(ctx, client, client.list_all_templates)
    except SbxError:
        templates = []
    kind = await asyncio.to_thread(service.sandbox_agent_kind, info, templates)
    if kind != "opencode":
        await ctx.log(
            f"agent server restart skipped in sandbox {sandbox}: "
            f"no agent server for {kind or 'unknown'} image (no_agent_server)"
        )
        ctx.step(
            "restart",
            _title("restart"),
            StepStatus.SKIPPED,
            detail={"reason": "no_agent_server"},
        )
        return

    async def wake() -> None:
        await call_cli(ctx, client, client.wake_agent, sandbox)

    async def wait_ready() -> None:
        while True:
            try:
                await call_cli(ctx, client, client.agent_models, sandbox)
                return
            except SbxError:
                await asyncio.sleep(0.25)

    try:
        await restart_agent_server(ctx, client, sandbox, wake, wait_ready)
    except (CodeError, SbxError):
        ctx.step("restart", _title("restart"), StepStatus.FAILED)
        raise
    await ctx.log(f"agent server restarted in sandbox {sandbox}")
    ctx.step("restart", _title("restart"), StepStatus.SUCCEEDED, detail={"restarted": True})


async def run_install(
    ctx: OperationContext, service: CertificateService, sandbox: str, certificate_name: str
) -> None:
    """``cert.install``: check → install (tee + update) → verify → restart."""
    client = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _title("check"), StepStatus.RUNNING)
    try:
        pem = await asyncio.to_thread(service.certificate_pem, certificate_name)
    except CodeError as error:
        await ctx.log(
            f"certificate {certificate_name} is not usable: {error.body.code}",
            level=LogLevel.ERROR,
        )
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"reason": error.body.code})
        raise
    try:
        info = await call_cli(ctx, client, client.inspect, sandbox)
    except SbxError as error:
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"found": False})
        if _is_not_found(error):
            raise _sandbox_not_found(sandbox, error) from error
        raise
    if info.state != "running":
        await ctx.log(f"sandbox {sandbox} is not running: {info.state}", level=LogLevel.ERROR)
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"state": info.state})
        raise CodeError(
            ErrorBody(
                code="certificate.sandbox_not_running",
                params={"name": sandbox, "state": info.state},
                technical=f"sandbox {sandbox} is not running: {info.state}",
            )
        )
    ctx.step("check", _title("check"), StepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("install", _title("install"), StepStatus.RUNNING)
    file_name = certificate_file_name(certificate_name)
    await ctx.log(f"installing certificate {certificate_name} into sandbox {sandbox}")
    try:
        await call_cli(ctx, client, client.install_certificate_file, sandbox, file_name, pem)
        await call_cli(ctx, client, client.update_ca_certificates, sandbox)
    except SbxError:
        ctx.step("install", _title("install"), StepStatus.FAILED)
        raise
    ctx.step("install", _title("install"), StepStatus.SUCCEEDED)
    # Хранилище доверия уже изменено: отмена отсюда оставила бы песочницу без сверки и перезапуска.
    ctx.set_cancellable(False)
    await ctx.log("certificate is installed; the operation continues without cancellation")

    await checkpoint(ctx)
    ctx.step("verify", _title("verify"), StepStatus.RUNNING)
    # Успех установки - ссылка на файл в хранилище доверия. Доверие самому
    # сертификату зависит от того, установлен ли его издатель: промежуточный
    # центр, поставленный раньше корневого, в хранилище, но openssl verify его
    # отклоняет (проверено настоящей пробой) - это предупреждение, не сбой.
    try:
        present = await call_cli(ctx, client, client.certificate_in_store, sandbox, file_name)
    except SbxError:
        ctx.step("verify", _title("verify"), StepStatus.FAILED)
        raise
    if not present:
        await ctx.log(
            f"certificate {certificate_name} is not linked in the trust store of sandbox {sandbox}",
            level=LogLevel.ERROR,
        )
        ctx.step("verify", _title("verify"), StepStatus.FAILED, detail={"inStore": False})
        raise CodeError(
            ErrorBody(
                code="certificate.verify_failed",
                params={"name": certificate_name, "sandbox": sandbox},
                technical="certificate file is not linked in the system trust store",
            )
        )
    try:
        output = await call_cli(ctx, client, client.verify_certificate, sandbox, pem)
    except SbxError as error:
        ctx.step("verify", _title("verify"), StepStatus.FAILED)
        if error.body.code == "sbx.cancelled":
            raise
        raise CodeError(
            ErrorBody(
                code="certificate.verify_failed",
                params={"name": certificate_name, "sandbox": sandbox},
                technical=f"certificate verification failed: {error.body.technical}",
                output=error.body.output,
            )
        ) from error
    if not _verify_ok(output):
        await ctx.log(
            f"certificate {certificate_name} is installed, but its issuer is not trusted "
            f"yet in sandbox {sandbox}: {output.strip()[:200]}",
            level=LogLevel.WARNING,
        )
        ctx.step(
            "verify",
            _title("verify"),
            StepStatus.SUCCEEDED,
            detail={"inStore": True, "issuerTrusted": False},
        )
    else:
        ctx.step(
            "verify",
            _title("verify"),
            StepStatus.SUCCEEDED,
            detail={"inStore": True, "issuerTrusted": True},
        )

    await checkpoint(ctx)
    await _restart_after_trust_change(ctx, service, client, sandbox, info)


async def run_uninstall(
    ctx: OperationContext, service: CertificateService, sandbox: str, certificate_name: str
) -> None:
    """``cert.uninstall``: check → remove (rm + update) → verify (файла нет) → restart."""
    client = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _title("check"), StepStatus.RUNNING)
    try:
        service.validate_certificate_name(certificate_name)
    except CodeError as error:
        await ctx.log(
            f"certificate name {certificate_name!r} is invalid: {error.body.code}",
            level=LogLevel.ERROR,
        )
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"reason": error.body.code})
        raise
    try:
        info = await call_cli(ctx, client, client.inspect, sandbox)
    except SbxError as error:
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"found": False})
        if _is_not_found(error):
            raise _sandbox_not_found(sandbox, error) from error
        raise
    if info.state != "running":
        await ctx.log(f"sandbox {sandbox} is not running: {info.state}", level=LogLevel.ERROR)
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"state": info.state})
        raise CodeError(
            ErrorBody(
                code="certificate.sandbox_not_running",
                params={"name": sandbox, "state": info.state},
                technical=f"sandbox {sandbox} is not running: {info.state}",
            )
        )
    file_name = certificate_file_name(certificate_name)
    try:
        files = await call_cli(ctx, client, client.list_certificate_files, sandbox)
    except SbxError:
        ctx.step("check", _title("check"), StepStatus.FAILED)
        raise
    if file_name not in files:
        await ctx.log(
            f"certificate file {file_name} is not installed in sandbox {sandbox}",
            level=LogLevel.ERROR,
        )
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"installed": False})
        raise CodeError(
            ErrorBody(
                code="certificate.not_installed",
                params={"name": certificate_name, "sandbox": sandbox},
                technical=f"{file_name} is not installed in sandbox {sandbox}",
            )
        )
    ctx.step("check", _title("check"), StepStatus.SUCCEEDED, detail={"installed": True})

    await checkpoint(ctx)
    ctx.step("remove", _title("remove"), StepStatus.RUNNING)
    await ctx.log(f"removing certificate {certificate_name} from sandbox {sandbox}")
    try:
        await call_cli(ctx, client, client.remove_certificate_file, sandbox, file_name)
        await call_cli(ctx, client, client.update_ca_certificates, sandbox)
    except SbxError:
        ctx.step("remove", _title("remove"), StepStatus.FAILED)
        raise
    ctx.step("remove", _title("remove"), StepStatus.SUCCEEDED)
    # Доверие уже изменено: отмена отсюда оставила бы песочницу без сверки и перезапуска.
    ctx.set_cancellable(False)
    await ctx.log("certificate is removed; the operation continues without cancellation")

    await checkpoint(ctx)
    ctx.step("verify", _title("verify"), StepStatus.RUNNING)
    try:
        remaining = await call_cli(ctx, client, client.list_certificate_files, sandbox)
    except SbxError:
        ctx.step("verify", _title("verify"), StepStatus.FAILED)
        raise
    if file_name in remaining:
        await ctx.log(
            f"certificate file {file_name} is still present in sandbox {sandbox}",
            level=LogLevel.ERROR,
        )
        ctx.step("verify", _title("verify"), StepStatus.FAILED, detail={"removed": False})
        raise CodeError(
            ErrorBody(
                code="certificate.verify_failed",
                params={"name": certificate_name, "sandbox": sandbox},
                technical=f"{file_name} is still present in sandbox {sandbox} after removal",
            )
        )
    ctx.step("verify", _title("verify"), StepStatus.SUCCEEDED, detail={"removed": True})

    await checkpoint(ctx)
    await _restart_after_trust_change(ctx, service, client, sandbox, info)


__all__ = ["NOT_FOUND_DETAIL", "run_install", "run_uninstall"]
