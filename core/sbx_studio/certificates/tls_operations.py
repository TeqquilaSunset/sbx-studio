"""Обработчик операции ``cert.tls_check``: проверка TLS провайдера по шагам.

Операция — диагностика: её успех означает, что проверка проведена до вердикта,
а не что адрес прошёл проверку. Сбоем операции считаются только невозможность
провести проверку (нет песочницы, песочница остановлена, нет ``sbx``, отмена).
Проверка на хосте только читает системное хранилище доверия (FR-CRT-11).
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable, Sequence
from typing import TYPE_CHECKING

from pydantic import JsonValue

from sbx_studio.certificates.host_probe import probe_certificate, resolve_host
from sbx_studio.certificates.operations import _is_not_found, _sandbox_not_found
from sbx_studio.certificates.tls import (
    check_network_rule,
    command_missing,
    compute_verdict,
    parse_curl,
    parse_endpoint,
    parse_node_output,
    parse_openssl_certificate,
    parse_proxy,
)
from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.commands.sandboxes import (
    CERT_FILE_PREFIX,
    CERT_FILE_SUFFIX,
    SandboxCommandResult,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

if TYPE_CHECKING:
    from sbx_studio.certificates.service import CertificateService
    from sbx_studio.certificates.tls import Endpoint, ProxyAddress
    from sbx_studio.library.models import Provider
    from sbx_studio.sbx.client import SbxApi

_STEP_TITLES: dict[str, str] = {
    "check": "step.tls.check",
    "resolve": "step.tls.resolve",
    "host": "step.tls.host",
    "rule": "step.tls.rule",
    "sandbox": "step.tls.sandbox",
    "chain": "step.tls.chain",
    "agent": "step.tls.agent",
    "verdict": "step.tls.verdict",
}

_SKIPPED_STEPS: tuple[str, ...] = ("resolve", "host", "rule", "sandbox", "chain", "agent")
_UNRESOLVED_SKIPPED: tuple[str, ...] = ("sandbox", "chain", "agent")


def _title(step_id: str) -> Localized:
    return Localized(code=_STEP_TITLES[step_id])


def _endpoint_url(endpoint: Endpoint) -> str:
    return f"https://{endpoint.host}:{endpoint.port}/"


def _truncate(text: str, limit: int = 300) -> str:
    return text.strip()[:limit]


def _manual_certificate_names(files: Sequence[str]) -> list[str]:
    names: list[str] = []
    for file_name in files:
        if not (file_name.startswith(CERT_FILE_PREFIX) and file_name.endswith(CERT_FILE_SUFFIX)):
            continue
        name = file_name[len(CERT_FILE_PREFIX) : -len(CERT_FILE_SUFFIX)]
        if name and name not in names:
            names.append(name)
    return names


async def _run_blocking[T](ctx: OperationContext, action: Callable[[], T]) -> T:
    """Блокирующая проверка на хосте в потоке с отменой операции."""
    await checkpoint(ctx)
    task: asyncio.Task[T] = asyncio.ensure_future(asyncio.to_thread(action))
    waiter: asyncio.Task[bool] = asyncio.ensure_future(ctx.cancel.wait())
    try:
        done, _ = await asyncio.wait({task, waiter}, return_when=asyncio.FIRST_COMPLETED)
        if task in done:
            return task.result()
        raise asyncio.CancelledError
    finally:
        waiter.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await waiter
        if not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task


async def run_tls_check(
    ctx: OperationContext, service: CertificateService, sandbox: str, provider_name: str
) -> None:
    """``cert.tls_check``: check → resolve → host → rule → sandbox → chain → agent → verdict."""
    client = service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _title("check"), StepStatus.RUNNING)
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
    try:
        provider = await asyncio.to_thread(service.find_provider, provider_name)
    except CodeError as error:
        await ctx.log(
            f"provider {provider_name} is not available: {error.body.code}",
            level=LogLevel.ERROR,
        )
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"reason": error.body.code})
        raise
    endpoint = parse_endpoint(provider.endpoint)
    if endpoint is None:
        await ctx.log(
            f"provider {provider_name} has an unsupported endpoint: {provider.endpoint!r}",
            level=LogLevel.ERROR,
        )
        ctx.step("check", _title("check"), StepStatus.FAILED, detail={"reason": "endpoint_invalid"})
        raise CodeError(
            ErrorBody(
                code="tls.endpoint_invalid",
                params={"provider": provider_name, "endpoint": provider.endpoint},
                technical=f"provider endpoint is not a URL with a host: {provider.endpoint!r}",
            )
        )
    check_detail: dict[str, JsonValue] = {
        "provider": provider_name,
        "endpoint": provider.endpoint,
        "host": endpoint.host,
        "port": endpoint.port,
        "scheme": endpoint.scheme,
    }
    ctx.step("check", _title("check"), StepStatus.SUCCEEDED, detail=check_detail)

    if endpoint.scheme != "https":
        for step_id in _SKIPPED_STEPS:
            ctx.step(step_id, _title(step_id), StepStatus.SKIPPED, detail={"reason": "not_https"})
        await _verdict_step(
            ctx,
            client,
            sandbox,
            provider,
            scheme=endpoint.scheme,
            resolved=False,
            host_detail=None,
            rule_detail=None,
            sandbox_detail=None,
            chain_detail=None,
        )
        return

    await checkpoint(ctx)
    ctx.step("resolve", _title("resolve"), StepStatus.RUNNING)
    resolve_detail = await _run_blocking(
        ctx,
        lambda: resolve_host(endpoint.host, resolver=service.resolver),
    )
    resolved = resolve_detail.get("resolved") is True
    if resolved:
        raw_addresses = resolve_detail.get("addresses")
        addresses_list = raw_addresses if isinstance(raw_addresses, list) else []
        addresses = ", ".join(str(item) for item in addresses_list)
        await ctx.log(f"host {endpoint.host} resolved: {addresses}")
        ctx.step("resolve", _title("resolve"), StepStatus.SUCCEEDED, detail=resolve_detail)
    else:
        await ctx.log(
            f"host {endpoint.host} is not resolved: {resolve_detail.get('error', '')}",
            level=LogLevel.WARNING,
        )
        ctx.step("resolve", _title("resolve"), StepStatus.FAILED, detail=resolve_detail)

    host_detail: dict[str, JsonValue] | None = None
    if resolved:
        host_detail = await _run_host_step(ctx, service, endpoint)
    else:
        ctx.step(
            "host",
            _title("host"),
            StepStatus.SKIPPED,
            detail={"reason": "name_unresolved"},
        )

    rule_detail = await _run_rule_step(ctx, client, sandbox, endpoint)

    sandbox_detail: dict[str, JsonValue] | None = None
    chain_detail: dict[str, JsonValue] | None = None
    if resolved:
        sandbox_detail = await _run_sandbox_step(ctx, client, sandbox, endpoint)
        chain_detail = await _run_chain_step(ctx, client, sandbox, endpoint)
        await _run_agent_step(ctx, client, sandbox, endpoint)
    else:
        for step_id in _UNRESOLVED_SKIPPED:
            ctx.step(
                step_id,
                _title(step_id),
                StepStatus.SKIPPED,
                detail={"reason": "name_unresolved"},
            )

    await _verdict_step(
        ctx,
        client,
        sandbox,
        provider,
        scheme=endpoint.scheme,
        resolved=resolved,
        host_detail=host_detail,
        rule_detail=rule_detail,
        sandbox_detail=sandbox_detail,
        chain_detail=chain_detail,
    )


async def _verdict_step(
    ctx: OperationContext,
    client: SbxApi,
    sandbox: str,
    provider: Provider,
    *,
    scheme: str,
    resolved: bool,
    host_detail: dict[str, JsonValue] | None,
    rule_detail: dict[str, JsonValue] | None,
    sandbox_detail: dict[str, JsonValue] | None,
    chain_detail: dict[str, JsonValue] | None,
) -> dict[str, JsonValue]:
    await checkpoint(ctx)
    ctx.step("verdict", _title("verdict"), StepStatus.RUNNING)
    certificates = list(provider.certificates)
    verdict = compute_verdict(
        scheme=scheme,
        resolved=resolved,
        host=host_detail,
        rule=rule_detail,
        sandbox=sandbox_detail,
        chain=chain_detail,
        certificates=certificates,
        installed_manual=[],
    )
    if verdict.get("verdict") == "fix_sandbox" and certificates:
        try:
            files = await call_cli(ctx, client, client.list_certificate_files, sandbox)
        except SbxError as error:
            await ctx.log(
                f"cannot list installed certificates in sandbox {sandbox}: {error.body.code}",
                level=LogLevel.WARNING,
            )
            files = []
        verdict = compute_verdict(
            scheme=scheme,
            resolved=resolved,
            host=host_detail,
            rule=rule_detail,
            sandbox=sandbox_detail,
            chain=chain_detail,
            certificates=certificates,
            installed_manual=_manual_certificate_names(files),
        )
    await ctx.log(
        f"tls check verdict: {verdict.get('verdict')} "
        f"chainVerifiedAt={verdict.get('chainVerifiedAt')} "
        f"certificate={verdict.get('certificate')}"
    )
    ctx.step(
        "verdict",
        _title("verdict"),
        StepStatus.SUCCEEDED if verdict.get("verdict") == "ok" else StepStatus.FAILED,
        detail=verdict,
    )
    return verdict


async def _run_host_step(
    ctx: OperationContext, service: CertificateService, endpoint: Endpoint
) -> dict[str, JsonValue]:
    await checkpoint(ctx)
    ctx.step("host", _title("host"), StepStatus.RUNNING)
    detail = await _run_blocking(
        ctx,
        lambda: probe_certificate(
            endpoint.host,
            endpoint.port,
            connector=service.connector,
        ),
    )
    if detail.get("ok") is True:
        await ctx.log(
            f"host {endpoint.host}:{endpoint.port} trusted certificate: "
            f"subject={detail.get('subject')} notAfter={detail.get('notAfter')}"
        )
        ctx.step("host", _title("host"), StepStatus.SUCCEEDED, detail=detail)
    elif detail.get("trusted") is False:
        await ctx.log(
            f"host {endpoint.host}:{endpoint.port} certificate is not trusted: "
            f"verifyCode={detail.get('verifyCode')} message={detail.get('message')}",
            level=LogLevel.WARNING,
        )
        ctx.step("host", _title("host"), StepStatus.FAILED, detail=detail)
    else:
        await ctx.log(
            f"host {endpoint.host}:{endpoint.port} connection failed: {detail.get('error')}",
            level=LogLevel.WARNING,
        )
        ctx.step("host", _title("host"), StepStatus.FAILED, detail=detail)
    return detail


async def _run_rule_step(
    ctx: OperationContext, client: SbxApi, sandbox: str, endpoint: Endpoint
) -> dict[str, JsonValue] | None:
    await checkpoint(ctx)
    ctx.step("rule", _title("rule"), StepStatus.RUNNING)
    try:
        rules = await call_cli(ctx, client, client.policy_list)
    except SbxError as error:
        await ctx.log(
            f"cannot read network rules of sandbox {sandbox}: "
            f"{error.body.code}: {error.body.technical}",
            level=LogLevel.WARNING,
        )
        ctx.step(
            "rule",
            _title("rule"),
            StepStatus.SKIPPED,
            detail={"reason": "rules_unavailable"},
        )
        return None
    detail = check_network_rule(rules, sandbox, endpoint.host, endpoint.port)
    granted = detail.get("granted") is True
    await ctx.log(
        f"network rule for {detail.get('resource')}: granted={granted} "
        f"source={detail.get('source', 'none')}"
    )
    ctx.step(
        "rule",
        _title("rule"),
        StepStatus.SUCCEEDED if granted else StepStatus.FAILED,
        detail=detail,
    )
    return detail


async def _run_sandbox_step(
    ctx: OperationContext, client: SbxApi, sandbox: str, endpoint: Endpoint
) -> dict[str, JsonValue]:
    await checkpoint(ctx)
    ctx.step("sandbox", _title("sandbox"), StepStatus.RUNNING)
    url = _endpoint_url(endpoint)
    try:
        outcome = await call_cli(ctx, client, client.sandbox_curl, sandbox, url)
    except SbxError as error:
        await ctx.log(
            f"sandbox curl command failed: {error.body.code}: {error.body.technical}",
            level=LogLevel.WARNING,
        )
        exit_code = error.body.params.get("exitCode")
        detail: dict[str, JsonValue] = {
            "ok": False,
            "reason": "network",
            "exitCode": exit_code if isinstance(exit_code, int) else None,
            "message": _truncate(error.body.technical),
        }
        ctx.step("sandbox", _title("sandbox"), StepStatus.FAILED, detail=detail)
        return detail
    output = "\n".join(part for part in (outcome.stderr, outcome.stdout) if part)
    if command_missing(outcome.exit_code, output, "curl"):
        await ctx.log("curl is not available in sandbox", level=LogLevel.WARNING)
        detail = {"reason": "no_curl"}
        ctx.step("sandbox", _title("sandbox"), StepStatus.SKIPPED, detail=detail)
        return detail
    detail = parse_curl(outcome.exit_code, outcome.stdout, outcome.stderr)
    ok = detail.get("ok") is True
    await ctx.log(
        f"sandbox curl: exit={outcome.exit_code} ok={ok} "
        f"reason={detail.get('reason', '')} httpCode={detail.get('httpCode', '')}"
    )
    ctx.step(
        "sandbox",
        _title("sandbox"),
        StepStatus.SUCCEEDED if ok else StepStatus.FAILED,
        detail=detail,
    )
    return detail


async def _openssl_probe(
    ctx: OperationContext,
    client: SbxApi,
    sandbox: str,
    endpoint: Endpoint,
    proxy: ProxyAddress | None,
) -> tuple[SandboxCommandResult | None, str]:
    try:
        outcome = await call_cli(
            ctx,
            client,
            client.sandbox_openssl,
            sandbox,
            endpoint.host,
            endpoint.port,
            proxy=proxy.address if proxy is not None else None,
        )
    except SbxError as error:
        return None, f"{error.body.code}: {error.body.technical}"
    output = "\n".join(part for part in (outcome.stderr, outcome.stdout) if part)
    return outcome, output


async def _run_chain_step(
    ctx: OperationContext, client: SbxApi, sandbox: str, endpoint: Endpoint
) -> dict[str, JsonValue]:
    await checkpoint(ctx)
    ctx.step("chain", _title("chain"), StepStatus.RUNNING)
    try:
        proxy_value = await call_cli(ctx, client, client.sandbox_env_value, sandbox, "HTTPS_PROXY")
    except SbxError as error:
        await ctx.log(
            f"cannot read HTTPS_PROXY in sandbox {sandbox}: {error.body.code}",
            level=LogLevel.WARNING,
        )
        proxy_value = None
    proxy = parse_proxy(proxy_value)
    if proxy is None:
        await ctx.log("HTTPS_PROXY is missing or is not http://<host>:<port>")
        detail: dict[str, JsonValue] = {"reason": "no_proxy_env"}
        ctx.step("chain", _title("chain"), StepStatus.SKIPPED, detail=detail)
        return detail

    direct_outcome, direct_output = await _openssl_probe(ctx, client, sandbox, endpoint, None)
    direct_cert = parse_openssl_certificate(direct_output) if direct_outcome is not None else None
    if direct_cert is None:
        message = _openssl_failure_message(direct_outcome, direct_output)
        await ctx.log(f"direct openssl probe failed: {message}", level=LogLevel.WARNING)
        detail = {"same": None, "reason": "direct_failed", "message": message}
        ctx.step("chain", _title("chain"), StepStatus.SKIPPED, detail=detail)
        return detail

    proxy_outcome, proxy_output = await _openssl_probe(ctx, client, sandbox, endpoint, proxy)
    proxy_cert = parse_openssl_certificate(proxy_output) if proxy_outcome is not None else None
    if proxy_cert is None:
        message = _openssl_failure_message(proxy_outcome, proxy_output)
        await ctx.log(f"proxied openssl probe failed: {message}", level=LogLevel.WARNING)
        detail = {"same": None, "reason": "proxy_failed", "message": message}
        ctx.step("chain", _title("chain"), StepStatus.SKIPPED, detail=detail)
        return detail

    same = direct_cert.fingerprint == proxy_cert.fingerprint
    await ctx.log(
        f"chain via proxy {proxy.address}: directIssuer={direct_cert.issuer} "
        f"proxyIssuer={proxy_cert.issuer} same={same} "
        f"directFingerprint={direct_cert.fingerprint} proxyFingerprint={proxy_cert.fingerprint}"
    )
    detail = {
        "proxy": proxy.address,
        "directIssuer": direct_cert.issuer,
        "proxyIssuer": proxy_cert.issuer,
        "same": same,
    }
    ctx.step(
        "chain",
        _title("chain"),
        StepStatus.SUCCEEDED if same else StepStatus.FAILED,
        detail=detail,
    )
    return detail


def _openssl_failure_message(outcome: SandboxCommandResult | None, output: str) -> str:
    text = _truncate(output)
    if text:
        return text
    if outcome is not None and outcome.exit_code is not None:
        return f"openssl exited with code {outcome.exit_code}"
    return "openssl did not return a certificate"


async def _run_agent_step(
    ctx: OperationContext, client: SbxApi, sandbox: str, endpoint: Endpoint
) -> dict[str, JsonValue]:
    await checkpoint(ctx)
    ctx.step("agent", _title("agent"), StepStatus.RUNNING)
    url = _endpoint_url(endpoint)
    try:
        outcome = await call_cli(ctx, client, client.sandbox_node, sandbox, url)
    except SbxError as error:
        await ctx.log(
            f"sandbox node command failed: {error.body.code}: {error.body.technical}",
            level=LogLevel.WARNING,
        )
        detail: dict[str, JsonValue] = {
            "ok": False,
            "reason": "network",
            "code": "",
            "message": _truncate(error.body.technical),
        }
        ctx.step("agent", _title("agent"), StepStatus.FAILED, detail=detail)
        return detail
    output = "\n".join(part for part in (outcome.stdout, outcome.stderr) if part)
    if command_missing(outcome.exit_code, output, "node"):
        await ctx.log("node is not available in sandbox", level=LogLevel.WARNING)
        detail = {"reason": "no_node"}
        ctx.step("agent", _title("agent"), StepStatus.SKIPPED, detail=detail)
        return detail
    detail = parse_node_output(output, exit_code=outcome.exit_code)
    ok = detail.get("ok") is True
    await ctx.log(
        f"sandbox node: exit={outcome.exit_code} ok={ok} "
        f"reason={detail.get('reason', '')} code={detail.get('code', '')}"
    )
    ctx.step(
        "agent",
        _title("agent"),
        StepStatus.SUCCEEDED if ok else StepStatus.FAILED,
        detail=detail,
    )
    return detail


__all__ = ["run_tls_check"]
