"""Смена режима глобальной политики и немедленное применение: модели и коды (FR-NET-10, T-3.2.4).

Смена режима — операция ``policy.init`` (шаги ``check`` → ``reset`` → ``wait`` →
``init`` → ``verify``, те же, что у ``policy.apply`` мастера; заголовки шагов — свои,
с именем режима): инициализировать поверх уже инициализированной политики
CLI отказывается (камень 61), поэтому режим меняется через сброс. Сброс удаляет
локальные правила, останавливает демона вместе с работающими песочницами и
перезапускает его; после готовности демона политика инициализируется выбранным
режимом. Смена на «разрешено всё» — третий класс опасности: подтверждение
(перечень последствий с живыми фактами, ввод слова) на стороне интерфейса.

Немедленное применение — операция ``policy.refresh`` (шаги ``command`` →
``verify``): ``sbx policy refresh`` заставляет демона сразу получить и применить
правила удалённого управления; действует на новые соединения, демон не
перезапускает.

Обработчик ``run_policy_init`` общий для службы и мастера ``policy.apply``
(deny-all): у каждого вызывающего свои заголовки шагов и коды ошибок; мастер
дополнительно делает свой шаг ``check`` (пропуск, если политика уже deny-all).
"""

from __future__ import annotations

import asyncio
import math
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Literal, Protocol

from pydantic import Field

from sbx_studio.diagnostics.daemon import (
    DAEMON_WAIT_SLICE_SEC,
    daemon_status_running,
    wait_daemon_state,
)
from sbx_studio.diagnostics.policy_mode import policy_mode_from_message
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation
from sbx_studio.ops.models import StepStatus as OpStepStatus
from sbx_studio.pipeline.runtime import checkpoint
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import DiagnoseCheck, DiagnoseReport
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

PolicyMode = Literal["allow-all", "balanced", "deny-all"]
POLICY_MODES: tuple[str, ...] = ("allow-all", "balanced", "deny-all")

#: Шаги операций ``policy.init`` и ``policy.refresh`` и коды заголовков шагов.
MODE_STEPS: tuple[str, ...] = ("check", "reset", "wait", "init", "verify")
MODE_STEP_TITLES: dict[str, str] = {
    "check": "step.policy_mode.check",
    "reset": "step.policy_mode.reset",
    "wait": "step.policy_mode.wait",
    "init": "step.policy_mode.init",
    "verify": "step.policy_mode.verify",
}
MODE_TITLE_CODE = "op.policy.init"

REFRESH_STEPS: tuple[str, ...] = ("command", "verify")
REFRESH_STEP_TITLES: dict[str, str] = {
    "command": "step.policy_refresh.command",
    "verify": "step.policy_refresh.verify",
}
REFRESH_TITLE_CODE = "op.policy.refresh"

MODE_INVALID_CODE = "network.policy_mode_invalid"
DAEMON_NOT_READY_CODE = "network.daemon_not_ready"
POLICY_RESET_FAILED_CODE = "network.policy_reset_failed"
POLICY_INIT_FAILED_CODE = "network.policy_init_failed"
POLICY_REFRESH_FAILED_CODE = "network.policy_refresh_failed"

#: Ожидание готовности демона после сброса политики (камень 61: до 60 секунд).
DAEMON_READY_TIMEOUT_S = 60.0

#: Коды проверки запроса (400); остальные — 503.
POLICY_VALIDATION_CODES = frozenset({MODE_INVALID_CODE})

#: Коды ошибок CLI, доходящие до операции как есть: демо-режим честно отказывает
#  (записей меняющих команд в наборе нет), отмена — не сетевой сбой.
_CLI_PASSTHROUGH_CODES = frozenset({"sbx.demo_no_record", "sbx.cancelled"})

#: Проверка политики в отчёте ``sbx diagnose`` — тот же источник, что у мастера
#: и строки «Доктора» (10.22).
_POLICY_CHECK_ID = "global-network-policy"


@dataclass(frozen=True)
class PolicyInitCodes:
    """Коды ошибок общего обработчика инициализации; свои у каждого вызывающего.

    ``reset_failed``/``init_failed`` — коды сбоев самих команд; ``None`` значит
    «ошибка CLI доходит как есть» (мастер ``policy.apply`` сохраняет прежнее
    поведение — кодированную ошибку CLI без сетевой обёртки).
    """

    reset_failed: str | None
    daemon_not_ready: str
    init_failed: str | None
    verify_failed: str


#: Коды службы глобальной политики (10.58).
NETWORK_POLICY_INIT_CODES = PolicyInitCodes(
    reset_failed=POLICY_RESET_FAILED_CODE,
    daemon_not_ready=DAEMON_NOT_READY_CODE,
    init_failed=POLICY_INIT_FAILED_CODE,
    verify_failed=POLICY_INIT_FAILED_CODE,
)


class PolicyModeBody(CamelModel):
    """Тело POST /network/policy/mode: новый режим глобальной политики.

    Поле — строка без перечня допустимых значений: неизвестный режим отвечает
    400 ``network.policy_mode_invalid`` от службы, а не стандартным 422.
    """

    mode: str = Field(max_length=32)


class GlobalPolicyControl(Protocol):
    """Стык службы глобальной политики."""

    def submit_mode(self, mode: str) -> Operation:
        """Операция ``policy.init``: сменить режим глобальной политики через сброс."""

    def submit_refresh(self) -> Operation:
        """Операция ``policy.refresh``: применить правила удалённого управления сразу."""


class GlobalPolicyService:
    """Служба смены режима и немедленного применения (FR-NET-10).

    ``invalidate_health`` — сброс кеша «Доктора»: после сброса политики демон
    перезапущен, и прежнее состояние здоровья устарело (10.49).
    """

    def __init__(
        self,
        *,
        client: SbxApi | None,
        engine: OperationEngine,
        invalidate_health: Callable[[], None] | None = None,
    ) -> None:
        self._client = client
        self._engine = engine
        self._invalidate_health = invalidate_health

    def submit_mode(self, mode: str) -> Operation:
        """Операция ``policy.init``: сменить режим через сброс; проверка — до подачи."""
        if mode not in POLICY_MODES:
            raise CodeError(
                ErrorBody(
                    code=MODE_INVALID_CODE,
                    params={"mode": mode},
                    technical=f"unknown global policy mode: {mode}",
                )
            )
        client = self._require_client()
        return self._engine.submit(
            lambda ctx: _run_mode_change(ctx, client, mode, self._invalidate_health),
            type="policy.init",
            title=Localized(code=MODE_TITLE_CODE, params={"mode": mode}),
            cancellable=True,
        )

    def submit_refresh(self) -> Operation:
        """Операция ``policy.refresh``: применить правила удалённого управления сразу."""
        client = self._require_client()
        return self._engine.submit(
            lambda ctx: _run_refresh(ctx, client),
            type="policy.refresh",
            title=Localized(code=REFRESH_TITLE_CODE),
            cancellable=True,
        )

    def _require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client


# --- общий обработчик инициализации политики (служба и мастер) ----------------


async def run_policy_init(
    ctx: OperationContext,
    client: SbxApi,
    mode: str,
    *,
    titles: Mapping[str, str],
    codes: PolicyInitCodes,
    reset_first: bool = True,
    daemon_ready: Callable[[SbxApi], Callable[[], bool]] | None = None,
    daemon_timeout_s: float | None = None,
    daemon_slice_s: float | None = None,
    invalidate: Callable[[], None] | None = None,
) -> None:
    """Шаги ``reset`` → ``wait`` → ``init`` → ``verify`` смены режима (T-3.2.4).

    Шаг ``check`` вызывающая сторона делает сама: у службы это живые факты
    (сколько правил пропадёт и сколько песочниц остановится), у мастера —
    чтение текущего режима с пропуском, если он уже ``deny-all``. Готовность
    демона ждётся общим помощником управления демоном (T-3.6.1) — и только
    после сброса: без сброса демон заведомо работает, его только что опрашивал
    шаг ``check``. Источник опроса свой у каждого вызывающего (по умолчанию
    ``sbx daemon status``).
    """
    timeout_s = DAEMON_READY_TIMEOUT_S if daemon_timeout_s is None else daemon_timeout_s
    slice_s = DAEMON_WAIT_SLICE_SEC if daemon_slice_s is None else daemon_slice_s
    probe = (daemon_ready or daemon_status_running)(client)
    try:
        if reset_first:
            await checkpoint(ctx)
            # После успешного сброса прежней политики нет: отмена оставила бы
            # машину без правил, поэтому дальше операция не отменяется (10.6.6).
            ctx.set_cancellable(False)
            await ctx.log("policy reset is irreversible for this operation: cancellation disabled")
            await _reset_step(ctx, client, titles, codes)
            await _wait_step(ctx, probe, timeout_s, slice_s, titles, codes, mode)

        await _init_step(ctx, client, mode, titles, codes)
        await _verify_step(ctx, client, mode, titles, codes)
    finally:
        if invalidate is not None:
            invalidate()


async def _wait_step(
    ctx: OperationContext,
    probe: Callable[[], bool],
    timeout_s: float,
    slice_s: float,
    titles: Mapping[str, str],
    codes: PolicyInitCodes,
    mode: str,
) -> None:
    """Ждёт готовности демона после сброса; отменяемо на каждом такте."""
    await checkpoint(ctx)
    ctx.step("wait", _title(titles, "wait", mode), OpStepStatus.RUNNING)
    waited = await wait_daemon_state(ctx, probe, timeout_sec=timeout_s, slice_sec=slice_s)
    if not waited.ready:
        ctx.step("wait", _title(titles, "wait", mode), OpStepStatus.FAILED)
        await ctx.log("daemon did not come back after the policy reset", LogLevel.ERROR)
        raise CodeError(
            ErrorBody(
                code=codes.daemon_not_ready,
                # Целые секунды вверх (не меньше единицы) — как у операций демона.
                params={"seconds": max(1, math.ceil(timeout_s))},
                technical=f"daemon is not running {timeout_s:.0f} s after policy reset",
            )
        )
    ctx.step(
        "wait",
        _title(titles, "wait", mode),
        OpStepStatus.SUCCEEDED,
        detail={"attempts": waited.attempts},
    )
    await ctx.log(f"daemon is running again after {waited.attempts} attempt(s)")


async def _reset_step(
    ctx: OperationContext,
    client: SbxApi,
    titles: Mapping[str, str],
    codes: PolicyInitCodes,
) -> None:
    """``sbx policy reset --force``: правила удалены, демон перезапущен (камень 61)."""
    await checkpoint(ctx)
    ctx.step("reset", _title(titles, "reset", ""), OpStepStatus.RUNNING)
    await ctx.log(
        "running sbx policy reset --force (the daemon restarts and running sandboxes stop)"
    )
    try:
        output = await asyncio.to_thread(client.policy_reset, force=True)
    except SbxError as error:
        ctx.step("reset", _title(titles, "reset", ""), OpStepStatus.FAILED)
        raise _cli_failure(error, codes.reset_failed, "policy reset") from error
    await _log_lines(ctx, output)
    ctx.step("reset", _title(titles, "reset", ""), OpStepStatus.SUCCEEDED)


async def _init_step(
    ctx: OperationContext,
    client: SbxApi,
    mode: str,
    titles: Mapping[str, str],
    codes: PolicyInitCodes,
) -> None:
    """``sbx policy init <режим>`` после готовности демона."""
    await checkpoint(ctx)
    ctx.step("init", _title(titles, "init", mode), OpStepStatus.RUNNING)
    await ctx.log(f"running sbx policy init {mode}")
    try:
        output = await asyncio.to_thread(client.policy_init, mode)
    except SbxError as error:
        ctx.step("init", _title(titles, "init", mode), OpStepStatus.FAILED)
        raise _cli_failure(error, codes.init_failed, "policy init") from error
    await _log_lines(ctx, output)
    ctx.step("init", _title(titles, "init", mode), OpStepStatus.SUCCEEDED)


async def _verify_step(
    ctx: OperationContext,
    client: SbxApi,
    mode: str,
    titles: Mapping[str, str],
    codes: PolicyInitCodes,
) -> None:
    """Проверка по отчёту ``sbx diagnose``: режим совпал с выбранным."""
    await checkpoint(ctx)
    ctx.step("verify", _title(titles, "verify", mode), OpStepStatus.RUNNING)
    report = await asyncio.to_thread(client.diagnose)
    check = _diagnose_check(report)
    verified_mode = policy_mode_from_message(check.message) if check is not None else "unknown"
    if check is None or verified_mode != mode:
        ctx.step(
            "verify",
            _title(titles, "verify", mode),
            OpStepStatus.FAILED,
            detail={"mode": verified_mode},
        )
        await ctx.log(
            f"policy verification failed: expected {mode}, got {verified_mode}",
            LogLevel.ERROR,
        )
        raise CodeError(
            ErrorBody(
                code=codes.verify_failed,
                params={"mode": verified_mode},
                technical=f"global network policy after init is {verified_mode}",
            )
        )
    ctx.step(
        "verify",
        _title(titles, "verify", mode),
        OpStepStatus.SUCCEEDED,
        detail={"mode": verified_mode},
    )
    await ctx.log(f"global network policy is {mode}")


# --- обработчики операций службы ----------------------------------------------


async def _run_mode_change(
    ctx: OperationContext, client: SbxApi, mode: str, invalidate: Callable[[], None] | None
) -> None:
    """Шаг ``check`` с живыми фактами, затем общий сброс → ожидание → инициализация."""
    await checkpoint(ctx)
    ctx.step("check", _title(MODE_STEP_TITLES, "check", mode), OpStepStatus.RUNNING)
    rules = await asyncio.to_thread(client.policy_list)
    sandboxes = await asyncio.to_thread(client.list_sandboxes)
    editable = sum(1 for rule in rules.rules if rule.editable)
    running = sum(1 for item in sandboxes if item.status == "running")
    await ctx.log(f"the reset removes {editable} local rule(s)")
    await ctx.log(f"the reset stops {running} running sandbox(es)")
    ctx.step(
        "check",
        _title(MODE_STEP_TITLES, "check", mode),
        OpStepStatus.SUCCEEDED,
        detail={"editableRules": editable, "runningSandboxes": running},
    )
    await run_policy_init(
        ctx,
        client,
        mode,
        titles=MODE_STEP_TITLES,
        codes=NETWORK_POLICY_INIT_CODES,
        reset_first=True,
        invalidate=invalidate,
    )


async def _run_refresh(ctx: OperationContext, client: SbxApi) -> None:
    """``sbx policy refresh``, затем проверка, что ``policy ls --json`` отвечает."""
    await checkpoint(ctx)
    ctx.step("command", _title(REFRESH_STEP_TITLES, "command", ""), OpStepStatus.RUNNING)
    await ctx.log("running sbx policy refresh")
    try:
        output = await asyncio.to_thread(client.policy_refresh)
    except SbxError as error:
        ctx.step("command", _title(REFRESH_STEP_TITLES, "command", ""), OpStepStatus.FAILED)
        raise _cli_failure(error, POLICY_REFRESH_FAILED_CODE, "policy refresh") from error
    await _log_lines(ctx, output)
    ctx.step("command", _title(REFRESH_STEP_TITLES, "command", ""), OpStepStatus.SUCCEEDED)

    await checkpoint(ctx)
    ctx.step("verify", _title(REFRESH_STEP_TITLES, "verify", ""), OpStepStatus.RUNNING)
    try:
        rules = await asyncio.to_thread(client.policy_list)
    except SbxError as error:
        ctx.step("verify", _title(REFRESH_STEP_TITLES, "verify", ""), OpStepStatus.FAILED)
        raise _cli_failure(error, POLICY_REFRESH_FAILED_CODE, "policy ls") from error
    await ctx.log(f"policy ls answers: {len(rules.rules)} rule(s)")
    ctx.step("verify", _title(REFRESH_STEP_TITLES, "verify", ""), OpStepStatus.SUCCEEDED)


# --- помощники ----------------------------------------------------------------


def _title(titles: Mapping[str, str], step: str, mode: str) -> Localized:
    """Заголовок шага; имя режима идёт параметром (неиспользованные — безвредны)."""
    return Localized(code=titles[step], params={"mode": mode})


def _diagnose_check(report: DiagnoseReport) -> DiagnoseCheck | None:
    for check in report.checks:
        if check.id == _POLICY_CHECK_ID:
            return check
    return None


async def _log_lines(ctx: OperationContext, output: str) -> None:
    for line in output.splitlines():
        if line.strip():
            await ctx.log(line)


def _cli_failure(error: SbxError, code: str | None, what: str) -> CodeError:
    """Сбой команды — код вызывающего; демо-отказ и отмена доходят как есть."""
    if code is None or error.body.code in _CLI_PASSTHROUGH_CODES:
        return error
    return CodeError(
        ErrorBody(
            code=code,
            params={"exitCode": error.body.params.get("exitCode")},
            technical=error.body.technical or f"sbx {what} failed",
            output=error.body.output,
        )
    )


__all__ = [
    "DAEMON_NOT_READY_CODE",
    "DAEMON_READY_TIMEOUT_S",
    "MODE_INVALID_CODE",
    "MODE_STEPS",
    "MODE_STEP_TITLES",
    "MODE_TITLE_CODE",
    "NETWORK_POLICY_INIT_CODES",
    "POLICY_INIT_FAILED_CODE",
    "POLICY_MODES",
    "POLICY_REFRESH_FAILED_CODE",
    "POLICY_RESET_FAILED_CODE",
    "POLICY_VALIDATION_CODES",
    "REFRESH_STEPS",
    "REFRESH_STEP_TITLES",
    "REFRESH_TITLE_CODE",
    "GlobalPolicyControl",
    "GlobalPolicyService",
    "PolicyInitCodes",
    "PolicyMode",
    "PolicyModeBody",
    "run_policy_init",
]
