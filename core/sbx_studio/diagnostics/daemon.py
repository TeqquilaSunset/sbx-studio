"""Управление демоном ``sbx``: операции ``system.daemon.*`` и автозапуск (FR-DIA-07, T-3.6.1).

После перезагрузки машины демон ``sandboxd`` остановлен — обычный процесс
пользователя без автозапуска. Служба подаёт операции запуска, перезапуска и
остановки: команда идёт через адаптер, готовность — опрос ``sbx daemon status``
до ``running`` (шаг ``wait``, не дольше 60 с), подтверждение — тот же источник,
что у строки ``daemon`` «Доктора» (``sbx version --json``, поле
``server.state``; шаг ``verify``). При остановке шага ``wait`` нет. После любой
операции кеш здоровья «Доктора» сбрасывается, иначе до пяти минут показывается
прежнее состояние.

Запуск демона идёт через ``run_detached`` (платформа): поднятый ``sandboxd``
не связан с жизненным циклом ядра — отмены операций, ``cancel_active`` клиента
и остановка приложения его не завершают. ``--detach`` обязателен: наличие
флага решает выявление возможностей (ключ ``daemon_detach``); нет флага —
операция завершается ``daemon.detach_unsupported`` с подсказкой интерфейса
о команде для терминала. В демо-режиме операции завершаются успехом без
вызова CLI (записей этих команд в демо-наборе нет).

Автозапуск: при старте ядра в настоящем режиме, если настройка
``daemon_auto_start`` включена, состояние демона проверяется один раз тем же
источником, что «Доктор»; демон не работает — подаётся одна операция запуска,
без цикла повторов. Неудачная проверка — только техническая запись в журнал
ядра (по-английски).
"""

from __future__ import annotations

import asyncio
import logging
import math
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING

from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation
from sbx_studio.ops.models import StepStatus as OpStepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.capabilities import Capabilities
from sbx_studio.sbx.capability_table import KEY_DAEMON_DETACH
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized
from sbx_studio.store.settings import SettingsStore

if TYPE_CHECKING:
    from pydantic import JsonValue

    # HealthService — только тип: служба здоровья импортирует отсюда код
    # ``daemon.not_running``, встречный импорт на исполнении дал бы цикл.
    from sbx_studio.diagnostics.health import HealthService

_logger = logging.getLogger("sbx_studio.diagnostics.daemon")

#: Сколько ждём готовности демона после команды (T-3.6.1): подъём занимает
#: секунды, запас — на медленные машины.
DAEMON_WAIT_SEC = 60.0
#: Такт опроса готовности.
DAEMON_WAIT_SLICE_SEC = 1.0
#: Подтверждение запуска/перезапуска тем же источником, что «Доктор».
DAEMON_VERIFY_SEC = 10.0
#: Подтверждение остановки: демон должен уйти за это время.
DAEMON_STOP_VERIFY_SEC = 15.0

#: Действия с демоном; они же — суффиксы типов операций и кодов ошибок.
DAEMON_ACTIONS = ("start", "restart", "stop")

#: Код «демон не работает» (пакет 3.6): чтения и изменения, которым нужен демон
#: и которые не должны поднимать его сами (`settings`, `df`, `prune`), отвечают
#: им — запуск остаётся за автозапуском и кнопкой «Запустить демон».
NOT_RUNNING_CODE = "daemon.not_running"


# --- общий помощник ожидания --------------------------------------------------


@dataclass(frozen=True)
class DaemonWait:
    """Итог ожидания готовности демона: дождались ли и сколько было попыток."""

    ready: bool
    attempts: int


async def wait_daemon_state(
    ctx: OperationContext,
    ready: Callable[[], bool],
    *,
    timeout_sec: float,
    slice_sec: float = DAEMON_WAIT_SLICE_SEC,
) -> DaemonWait:
    """Общий помощник ожидания готовности демона (T-3.6.1): опрос до истины или до срока.

    Опрос — блокирующий вызов CLI, идёт в потоке (10.3.1): цикл событий не
    стоит, пока демон отвечает. Отмена проверяется на каждом такте —
    поднимается ``asyncio.CancelledError``. Сбой опроса (``SbxError``)
    считается «ещё не готово». Код ошибки при истечении срока поднимает
    вызывающая сторона: у операций демона это ``daemon.not_ready``, у
    мастера — ``onboarding.daemon_not_ready``.
    """
    deadline = time.monotonic() + timeout_sec
    attempts = 0
    while True:
        await checkpoint(ctx)
        attempts += 1
        try:
            if await asyncio.to_thread(ready):
                return DaemonWait(ready=True, attempts=attempts)
        except SbxError as error:
            _logger.info("daemon readiness probe failed: %s", error.body.code)
        if time.monotonic() >= deadline:
            return DaemonWait(ready=False, attempts=attempts)
        await asyncio.sleep(slice_sec)


def daemon_status_running(client: SbxApi) -> Callable[[], bool]:
    """Готов ли демон по ``sbx daemon status`` — источник шага ``wait``."""

    def ready() -> bool:
        status = client.daemon_status()
        return status.state == "running"

    return ready


def version_running(client: SbxApi) -> Callable[[], bool]:
    """Демон работает по ``sbx version --json`` — источник строки «Доктора»."""

    def ready() -> bool:
        version = client.version()
        return version.server.state == "running"

    return ready


def version_stopped(client: SbxApi) -> Callable[[], bool]:
    """Демон остановлен по ``sbx version --json`` — подтверждение остановки."""

    def ready() -> bool:
        version = client.version()
        return version.server.state != "running"

    return ready


# --- служба -------------------------------------------------------------------


class DaemonService:
    """Операции управления демоном и однократный автозапуск при старте ядра."""

    def __init__(
        self,
        *,
        client: SbxApi | None,
        engine: OperationEngine,
        health: HealthService,
        settings: SettingsStore,
        capabilities: Capabilities | None = None,
        demo: bool = False,
        wait_sec: float = DAEMON_WAIT_SEC,
        wait_slice_sec: float = DAEMON_WAIT_SLICE_SEC,
        verify_sec: float = DAEMON_VERIFY_SEC,
        stop_verify_sec: float = DAEMON_STOP_VERIFY_SEC,
    ) -> None:
        self._client = client
        self._engine = engine
        self._health = health
        self._settings = settings
        self._capabilities = capabilities
        self._demo = demo
        self._wait_sec = wait_sec
        self._wait_slice_sec = wait_slice_sec
        self._verify_sec = verify_sec
        self._stop_verify_sec = stop_verify_sec

    def submit(self, action: str) -> Operation:
        """Операция ``system.daemon.<action>``; без клиента ``sbx`` — ``system.no_sbx``."""
        if action not in DAEMON_ACTIONS:
            raise CodeError(
                ErrorBody(
                    code="daemon.action_unknown",
                    params={"action": action},
                    technical=f"unknown daemon action: {action}",
                )
            )
        if self._client is None:
            raise _no_sbx()
        handlers: dict[
            str, Callable[[OperationContext, SbxApi, DaemonService], Awaitable[None]]
        ] = {
            "start": _run_start,
            "restart": _run_restart,
            "stop": _run_stop,
        }
        handler = handlers[action]
        client = self._client
        return self._engine.submit(
            lambda ctx: handler(ctx, client, self),
            type=f"system.daemon.{action}",
            title=Localized(code=f"op.system.daemon.{action}"),
            cancellable=True,
        )

    async def autostart_once(self) -> None:
        """Однократный автозапуск демона при старте ядра (FR-DIA-07).

        Состояние демона проверяется тем же источником, что «Доктор»
        (``sbx version --json``); демон не работает — подаётся одна операция
        запуска. Без цикла повторов; неудачная проверка — запись в журнал ядра.
        """
        if self._demo or self._client is None:
            return
        if not self._settings.data.daemon_auto_start:
            return
        try:
            version = await asyncio.to_thread(self._client.version)
        except Exception as error:
            _logger.warning("daemon autostart check failed: %s: %s", type(error).__name__, error)
            return
        if version.server.state == "running":
            _logger.info("daemon autostart: daemon is already running")
            return
        _logger.info("daemon autostart: daemon is not running; submitting start operation")
        self.submit("start")


# --- обработчики операций -----------------------------------------------------


def _step(code: str, **params: JsonValue) -> Localized:
    return Localized(code=code, params=params)


async def _run_start(ctx: OperationContext, client: SbxApi, service: DaemonService) -> None:
    """``sbx daemon start --detach`` → ожидание готовности → подтверждение."""
    try:
        if service._demo:
            await _demo_steps(ctx, "start", with_wait=True)
            return
        detach = await _detach_supported(ctx, service)
        await checkpoint(ctx)
        ctx.step("command", _step("step.daemon.command"), OpStepStatus.RUNNING)
        await ctx.log("running sbx daemon start --detach")
        await _command(ctx, client, client.daemon_start, detach=detach, what="start")
        ctx.step("command", _step("step.daemon.command"), OpStepStatus.SUCCEEDED)
        await _wait_running(ctx, client, service, what="start")
    finally:
        service._health.invalidate()


async def _run_restart(ctx: OperationContext, client: SbxApi, service: DaemonService) -> None:
    """``sbx daemon restart`` → ожидание готовности → подтверждение."""
    try:
        if service._demo:
            await _demo_steps(ctx, "restart", with_wait=True)
            return
        await checkpoint(ctx)
        ctx.step("command", _step("step.daemon.command"), OpStepStatus.RUNNING)
        await ctx.log("running sbx daemon restart (running sandboxes will stop)", LogLevel.WARNING)
        await _command(ctx, client, client.daemon_restart, what="restart")
        ctx.step("command", _step("step.daemon.command"), OpStepStatus.SUCCEEDED)
        ctx.set_cancellable(False)
        await ctx.log("daemon restart is done; the operation continues without cancellation")
        await _wait_running(ctx, client, service, what="restart")
    finally:
        service._health.invalidate()


async def _run_stop(ctx: OperationContext, client: SbxApi, service: DaemonService) -> None:
    """``sbx daemon stop`` → подтверждение остановки (шага ``wait`` нет)."""
    try:
        if service._demo:
            await _demo_steps(ctx, "stop", with_wait=False)
            return
        await checkpoint(ctx)
        ctx.step("command", _step("step.daemon.command"), OpStepStatus.RUNNING)
        await ctx.log("running sbx daemon stop (running sandboxes will stop)", LogLevel.WARNING)
        await _command(ctx, client, client.daemon_stop, what="stop")
        ctx.step("command", _step("step.daemon.command"), OpStepStatus.SUCCEEDED)
        ctx.set_cancellable(False)
        await ctx.log("daemon stop is done; the operation continues without cancellation")

        await checkpoint(ctx)
        ctx.step("verify", _step("step.daemon.verify"), OpStepStatus.RUNNING)
        stopped = await wait_daemon_state(
            ctx,
            version_stopped(client),
            timeout_sec=service._stop_verify_sec,
            slice_sec=service._wait_slice_sec,
        )
        if not stopped.ready:
            ctx.step("verify", _step("step.daemon.verify"), OpStepStatus.FAILED)
            await ctx.log("daemon did not stop within the allotted time", LogLevel.ERROR)
            raise _not_ready(
                service._stop_verify_sec,
                technical=f"daemon did not stop within {service._stop_verify_sec:.0f} s",
            )
        ctx.step("verify", _step("step.daemon.verify"), OpStepStatus.SUCCEEDED)
        await ctx.log("daemon is stopped")
    finally:
        service._health.invalidate()


async def _demo_steps(ctx: OperationContext, action: str, *, with_wait: bool) -> None:
    """Демо-режим: шаги отмечаются успешными без вызова CLI (10.12)."""
    await checkpoint(ctx)
    ctx.step("command", _step("step.daemon.command"), OpStepStatus.SUCCEEDED)
    await ctx.log(f"demo mode: sbx daemon {action} is simulated")
    if with_wait:
        ctx.step("wait", _step("step.daemon.wait"), OpStepStatus.SUCCEEDED)
    ctx.step("verify", _step("step.daemon.verify"), OpStepStatus.SUCCEEDED)
    await ctx.log("demo mode: daemon state is simulated")


async def _wait_running(
    ctx: OperationContext, client: SbxApi, service: DaemonService, *, what: str
) -> None:
    """Шаги ``wait`` (опрос ``daemon status``) и ``verify`` (источник «Доктора»)."""
    await checkpoint(ctx)
    ctx.step("wait", _step("step.daemon.wait"), OpStepStatus.RUNNING)
    waited = await wait_daemon_state(
        ctx,
        daemon_status_running(client),
        timeout_sec=service._wait_sec,
        slice_sec=service._wait_slice_sec,
    )
    if not waited.ready:
        ctx.step("wait", _step("step.daemon.wait"), OpStepStatus.FAILED)
        await ctx.log(f"daemon is not running after {service._wait_sec:.0f} s", LogLevel.ERROR)
        raise _not_ready(
            service._wait_sec,
            technical=f"daemon did not come up within {service._wait_sec:.0f} s after {what}",
        )
    ctx.step(
        "wait",
        _step("step.daemon.wait"),
        OpStepStatus.SUCCEEDED,
        detail={"attempts": waited.attempts},
    )
    await ctx.log(f"daemon is running after {waited.attempts} attempt(s)")

    await checkpoint(ctx)
    ctx.step("verify", _step("step.daemon.verify"), OpStepStatus.RUNNING)
    verified = await wait_daemon_state(
        ctx,
        version_running(client),
        timeout_sec=service._verify_sec,
        slice_sec=service._wait_slice_sec,
    )
    if not verified.ready:
        ctx.step("verify", _step("step.daemon.verify"), OpStepStatus.FAILED)
        await ctx.log(
            "daemon verification failed: version does not report it running", LogLevel.ERROR
        )
        raise _not_ready(
            service._verify_sec,
            technical=(
                f"daemon is not confirmed running within {service._verify_sec:.0f} s after {what}"
            ),
        )
    ctx.step("verify", _step("step.daemon.verify"), OpStepStatus.SUCCEEDED)
    await ctx.log("daemon state is verified running")


async def _command(
    ctx: OperationContext,
    client: SbxApi,
    command: Callable[..., str],
    *,
    what: str,
    **kwargs: bool,
) -> None:
    """Команда адаптера в потоке с живым журналом; неуспех — код ``daemon.<what>_failed``.

    Вывод неудавшейся команды идёт в журнал операции (он же — в теле ошибки,
    ограниченным фрагментом); строки перезапуска и остановки уже пишутся мостом
    на ходу, фрагмент добавляет то, что мост мог не успеть (отмена, сбой).
    """
    try:
        await call_cli(ctx, client, command, **kwargs)
    except SbxError as error:
        for line in error.body.output.splitlines():
            await ctx.log(line, LogLevel.ERROR)
        raise CodeError(
            ErrorBody(
                code=f"daemon.{what}_failed",
                params={"exitCode": error.body.params.get("exitCode")},
                technical=error.body.technical or f"sbx daemon {what} failed",
                output=error.body.output,
            )
        ) from error


async def _detach_supported(ctx: OperationContext, service: DaemonService) -> bool:
    """Есть ли у установленного ``sbx`` флаг ``--detach`` (ключ ``daemon_detach``).

    Снимка возможностей нет (тесты с подменой) — флаг считается доступным.
    """
    capabilities = service._capabilities
    if capabilities is None:
        return True
    snapshot = await asyncio.to_thread(capabilities.discover)
    if snapshot.has(KEY_DAEMON_DETACH):
        return True
    await ctx.log("installed sbx does not support --detach for daemon start", LogLevel.ERROR)
    raise CodeError(
        ErrorBody(
            code="daemon.detach_unsupported",
            technical="installed sbx does not advertise --detach for daemon start",
        )
    )


def _not_ready(timeout_sec: float, *, technical: str) -> CodeError:
    """Демон не ответил за отведённое время; параметр ``timeout`` — секунды."""
    return CodeError(
        ErrorBody(
            code="daemon.not_ready",
            params={"timeout": max(1, math.ceil(timeout_sec))},
            technical=technical,
        )
    )


def _no_sbx() -> CodeError:
    return CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))


__all__ = [
    "DAEMON_ACTIONS",
    "DAEMON_STOP_VERIFY_SEC",
    "DAEMON_VERIFY_SEC",
    "DAEMON_WAIT_SEC",
    "DAEMON_WAIT_SLICE_SEC",
    "NOT_RUNNING_CODE",
    "DaemonService",
    "DaemonWait",
    "daemon_status_running",
    "version_running",
    "version_stopped",
    "wait_daemon_state",
]
