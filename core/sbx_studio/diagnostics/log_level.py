"""Уровень журнала демона ``sbx``: модель, коды и служба (FR-DIA-11, T-3.6.4).

``sbx daemon log-level`` без аргументов печатает таблицу «CATEGORY LEVEL»
(категории ``general`` и ``proxy``); ``sbx daemon log-level set TARGET LEVEL``
меняет уровень категории или сразу всех (``all``). Изменение — операция
``system.log_level`` с журналом; действующий уровень виден в «Докторе» строкой
``log_level``.

Чтение и изменение требуют работающего демона — команда без демона
бессмысленна и сама его не поднимает, поэтому служба проверяет демона тем же
источником, что «Доктор» (``sbx version --json``, ``server.state``), и без
него отвечает ``daemon.not_running``. Неизвестный уровень отвергает сам CLI —
на подаче проверяется только форма значения.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable
from typing import TYPE_CHECKING

from sbx_studio.diagnostics.daemon import NOT_RUNNING_CODE
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation
from sbx_studio.ops.models import StepStatus as OpStepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel, UtcDateTime, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized, Params

if TYPE_CHECKING:
    from datetime import datetime

    # HealthService — только тип: модуль health импортирует отсюда коды строки,
    # встречный импорт на исполнении дал бы цикл.
    from sbx_studio.diagnostics.health import HealthService

#: Действующие уровни журнала демона по категориям.
GENERAL_CATEGORY = "general"
PROXY_CATEGORY = "proxy"

#: Цели команды ``daemon log-level set``: категория или все сразу.
LOG_LEVEL_TARGETS = ("proxy", "general", "all")

#: Форма имени уровня: строчные буквы и цифры («debug», «info»); содержание
#: (известный ли это уровень демону) отвергает сам CLI.
LEVEL_PATTERN = re.compile(r"^[a-z][a-z0-9]*$")

#: Проверка «Доктора»: уровни перечислены, ``debug`` — предупреждение.
HEALTH_DETAIL_CODE = "health.detail.log_level"
HEALTH_PROBLEM_CODE = "health.problem.log_level_debug"
HEALTH_SKIPPED_CODE = "health.detail.log_level_skipped"


class DaemonLogLevels(CamelModel):
    """Действующие уровни журнала демона; ``unknown`` — категория не прочитана."""

    checked_at: UtcDateTime
    general: str
    proxy: str


# --- коды контракта: переведены в словарях интерфейса -------------------------
UNAVAILABLE_CODE = "log_level.unavailable"
INVALID_CODE = "log_level.invalid"
FAILED_CODE = "log_level.failed"

#: Заголовки шагов операции ``system.log_level``.
LOG_LEVEL_STEP_CODES = ("step.log_level.command", "step.log_level.verify")


# --- служба -------------------------------------------------------------------


class LogLevelService:
    """Чтение уровней журнала демона и операция ``system.log_level`` (FR-DIA-11)."""

    def __init__(
        self,
        *,
        client: SbxApi | None,
        engine: OperationEngine,
        health: HealthService,
        demo: bool = False,
        clock: Callable[[], datetime] = utcnow,
    ) -> None:
        self._client = client
        self._engine = engine
        self._health = health
        self._demo = demo
        self._clock = clock

    def levels(self) -> DaemonLogLevels:
        """Действующие уровни; без демона — ``daemon.not_running``, сбой CLI — недоступен."""
        self._require_running()
        table = self._read_levels()
        return DaemonLogLevels(
            checked_at=self._clock(),
            general=table.get(GENERAL_CATEGORY, "unknown"),
            proxy=table.get(PROXY_CATEGORY, "unknown"),
        )

    def submit(self, target: str, level: str) -> Operation:
        """Операция ``system.log_level``: применить уровень к категории или всем."""
        if target not in LOG_LEVEL_TARGETS or not LEVEL_PATTERN.match(level):
            raise CodeError(
                ErrorBody(
                    code=INVALID_CODE,
                    params={"target": target, "level": level},
                    technical=f"invalid log level target/level: {target} {level}",
                )
            )
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        client = self._client
        return self._engine.submit(
            lambda ctx: _run_set(ctx, client, self, target, level),
            type="system.log_level",
            title=Localized(code="op.system.log_level", params={"target": target, "level": level}),
            params={"target": target, "level": level},
        )

    def _require_running(self) -> None:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        try:
            version = self._client.version()
        except SbxError as error:
            raise CodeError(
                ErrorBody(
                    code=NOT_RUNNING_CODE,
                    technical=f"daemon state check failed: {error.body.technical}",
                )
            ) from error
        if version.server.state != "running":
            raise CodeError(
                ErrorBody(
                    code=NOT_RUNNING_CODE,
                    params={"state": version.server.state},
                    technical=f"daemon is not running (state: {version.server.state})",
                )
            )

    def _read_levels(self) -> dict[str, str]:
        assert self._client is not None
        try:
            return self._client.daemon_log_level()
        except SbxError as error:
            raise CodeError(
                ErrorBody(
                    code=UNAVAILABLE_CODE,
                    params={"exitCode": error.body.params.get("exitCode")},
                    technical=error.body.technical or "sbx daemon log-level failed",
                    output=error.body.output,
                )
            ) from error


# --- обработчик операции ------------------------------------------------------


def _step(code: str) -> Localized:
    return Localized(code=code)


async def _run_set(
    ctx: OperationContext, client: SbxApi, service: LogLevelService, target: str, level: str
) -> None:
    """``sbx daemon log-level set`` → перечитывание уровней (10.50)."""
    try:
        if service._demo:
            await checkpoint(ctx)
            ctx.step("command", _step("step.log_level.command"), OpStepStatus.SUCCEEDED)
            await ctx.log(f"demo mode: sbx daemon log-level set {target} {level} is simulated")
            ctx.step("verify", _step("step.log_level.verify"), OpStepStatus.SUCCEEDED)
            await ctx.log("demo mode: daemon log levels are simulated")
            return
        await checkpoint(ctx)
        ctx.step("command", _step("step.log_level.command"), OpStepStatus.RUNNING)
        await ctx.log(f"running sbx daemon log-level set {target} {level}")
        try:
            await call_cli(ctx, client, client.daemon_log_level_set, target, level)
        except SbxError as error:
            ctx.step("command", _step("step.log_level.command"), OpStepStatus.FAILED)
            for line in error.body.output.splitlines():
                await ctx.log(line, LogLevel.ERROR)
            raise CodeError(
                ErrorBody(
                    code=FAILED_CODE,
                    params={"exitCode": error.body.params.get("exitCode")},
                    technical=error.body.technical or "sbx daemon log-level set failed",
                    output=error.body.output,
                )
            ) from error
        ctx.step("command", _step("step.log_level.command"), OpStepStatus.SUCCEEDED)
        ctx.set_cancellable(False)
        await ctx.log("daemon log-level set is done; the operation continues without cancellation")

        await checkpoint(ctx)
        ctx.step("verify", _step("step.log_level.verify"), OpStepStatus.RUNNING)
        try:
            table = await asyncio.to_thread(client.daemon_log_level)
        except SbxError as error:
            ctx.step("verify", _step("step.log_level.verify"), OpStepStatus.FAILED)
            for line in error.body.output.splitlines():
                await ctx.log(line, LogLevel.ERROR)
            raise CodeError(
                ErrorBody(
                    code=FAILED_CODE,
                    params={"exitCode": error.body.params.get("exitCode")},
                    technical=error.body.technical or "reading log levels back failed",
                    output=error.body.output,
                )
            ) from error
        detail: Params = {
            GENERAL_CATEGORY: table.get(GENERAL_CATEGORY, "unknown"),
            PROXY_CATEGORY: table.get(PROXY_CATEGORY, "unknown"),
        }
        ctx.step(
            "verify",
            _step("step.log_level.verify"),
            OpStepStatus.SUCCEEDED,
            detail=detail,
        )
        await ctx.log(
            f"log levels applied: general={detail[GENERAL_CATEGORY]} proxy={detail[PROXY_CATEGORY]}"
        )
    finally:
        service._health.invalidate()


__all__ = [
    "FAILED_CODE",
    "GENERAL_CATEGORY",
    "HEALTH_DETAIL_CODE",
    "HEALTH_PROBLEM_CODE",
    "HEALTH_SKIPPED_CODE",
    "INVALID_CODE",
    "LEVEL_PATTERN",
    "LOG_LEVEL_STEP_CODES",
    "LOG_LEVEL_TARGETS",
    "PROXY_CATEGORY",
    "UNAVAILABLE_CODE",
    "DaemonLogLevels",
    "LogLevelService",
]
