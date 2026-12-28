"""Выход из Docker, обновление и сброс ``sbx``: коды контракта (T-3.6.5, T-3.6.8, T-3.6.6).

Три действия обслуживания, каждое — операцией с журналом и с подтверждением
в интерфейсе:

- выход (FR-DIA-12): ``sbx logout --yes`` останавливает работающие песочницы
  и отзывает вход в Docker;
- обновление (FR-DIA-10): ``sbx update --yes`` ставит обновление, которое демон
  скачал и проверил, и перезапускает демон — работающие песочницы останавливаются;
- сброс (FR-DIA-08, третий класс опасности): ``sbx reset --force`` возвращает
  ``sbx`` в состояние после установки — песочницы, образы, шаблоны, политика,
  SSH-настройка, ключи (если не сохранены), вход и сам демон удаляются; после
  сброса мастер первого запуска доводит окружение до готовности.

Проверка демона на подаче обновления — тем же источником, что строка «Доктора»
(``sbx version --json``, поле ``server.state``): без работающего демона команда
бессмысленна (ставится то, что демон уже скачал), поэтому подача отвечает
``daemon.not_running``, и CLI сам демон не поднимает. Готовность демона после
обновления ждёт общий помощник управления демоном (T-3.6.1); шаг ``verify``
подтверждает версии клиента и демона свежим ``sbx version --json`` — другого
сигнала «обновление скачано/поставлено» у CLI нет.

Выход подтверждается отчётом ``sbx diagnose`` (проверка ``authentication``) —
тем же источником, что строка ``auth`` «Доктора»; сохранённая сессия входа
сбрасывается, чтобы интерфейс не показывал прежний вход. После сброса шаг
``refresh`` приводит в порядок то, что жило в приложении и ссылалось на ``sbx``:
шаги мастера первого запуска ``login``, ``policy``, ``telemetry``, ``ssh``
сбрасываются (остальные шаги не трогаются), кеши «Доктора», входа и возможностей
переснимаются, открытые экраны перечитываются событиями шины. Если настройка
``daemon_auto_start`` включена, в конце подаётся операция запуска демона (тот же
слот очереди ``settings`` — стартует после сброса). В демо-режиме все операции
завершаются успехом без вызова CLI (записей этих команд в демо-наборе нет).
"""

from __future__ import annotations

import asyncio
import logging
import math
from collections.abc import Callable
from typing import cast

from pydantic import JsonValue

from sbx_studio.diagnostics.daemon import (
    DAEMON_STOP_VERIFY_SEC,
    DAEMON_WAIT_SEC,
    DAEMON_WAIT_SLICE_SEC,
    NOT_RUNNING_CODE,
    DaemonService,
    daemon_status_running,
    version_stopped,
    wait_daemon_state,
)
from sbx_studio.diagnostics.health import HealthService
from sbx_studio.onboarding.state import parse_state, state_to_settings
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation
from sbx_studio.ops.models import StepStatus as OpStepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.capabilities import Capabilities
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import DiagnoseCheck
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized, Params
from sbx_studio.store.settings import Settings, SettingsStore

_logger = logging.getLogger("sbx_studio.diagnostics.maintenance")

LOGOUT_FAILED_CODE = "logout.failed"
UPDATE_FAILED_CODE = "update.failed"
RESET_FAILED_CODE = "reset.failed"

#: Заголовки шагов операций ``system.logout``, ``system.update`` и ``system.reset``.
LOGOUT_STEP_CODES = ("step.logout.command", "step.logout.verify")
UPDATE_STEP_CODES = ("step.update.command", "step.update.wait", "step.update.verify")
RESET_STEP_CODES = ("step.reset.command", "step.reset.verify", "step.reset.refresh")

#: Шаги мастера первого запуска, которые сбрасывает шаг ``refresh`` (FR-DIA-08):
#: всё, что жило в ``sbx`` и после сброса настраивается заново. Остальные шаги
#: (библиотека, образ, профиль) — состояние приложения, сброс их не трогает.
RESET_ONBOARDING_STEPS: tuple[str, ...] = ("login", "policy", "telemetry", "ssh")

#: Темы событий шины после сброса: открытые экраны перечитывают то, что жило в ``sbx``.
RESET_TOPICS: tuple[str, ...] = ("sandboxes.changed", "templates.changed", "secrets.changed")

#: Тема события после выхода из Docker: список песочниц мог измениться.
LOGOUT_TOPIC = "sandboxes.changed"

#: Проверка отчёта ``sbx diagnose``, отвечающая за вход в Docker (строка ``auth``).
AUTHENTICATION_CHECK_ID = "authentication"


# --- служба -------------------------------------------------------------------


class MaintenanceService:
    """Операции обслуживания ``sbx``: выход из Docker, обновление, сброс."""

    def __init__(
        self,
        *,
        client: SbxApi | None,
        engine: OperationEngine,
        health: HealthService,
        settings: SettingsStore,
        daemon: DaemonService,
        capabilities: Capabilities | None = None,
        publish: Callable[[str, Params], object] | None = None,
        login_reset: Callable[[], None] | None = None,
        demo: bool = False,
        wait_sec: float = DAEMON_WAIT_SEC,
        wait_slice_sec: float = DAEMON_WAIT_SLICE_SEC,
        stop_verify_sec: float = DAEMON_STOP_VERIFY_SEC,
    ) -> None:
        self._client = client
        self._engine = engine
        self._health = health
        self._settings = settings
        self._daemon = daemon
        self._capabilities = capabilities
        self._publish = publish
        self._login_reset = login_reset
        self._demo = demo
        self._wait_sec = wait_sec
        self._wait_slice_sec = wait_slice_sec
        self._stop_verify_sec = stop_verify_sec

    def submit_logout(self) -> Operation:
        """Операция ``system.logout``: остановить песочницы и отозвать вход в Docker."""
        client = self._require_client()
        return self._engine.submit(
            lambda ctx: _run_logout(ctx, client, self),
            type="system.logout",
            title=Localized(code="op.system.logout"),
            cancellable=True,
        )

    async def submit_update(self) -> Operation:
        """Операция ``system.update``; без работающего демона — ``daemon.not_running``.

        Проверка на подаче — быстрый ``sbx version --json`` (класс FAST, 10.5.3)
        в потоке: цикл событий не стоит, пока отвечает CLI. CLI не отвечает —
        демон заведомо не работает, ответ тот же. Сама подача идёт из цикла
        событий: из потока двигатель не планирует очередь (10.6.3).
        """
        client = self._require_client()
        if not self._demo:
            await asyncio.to_thread(_require_daemon_running, client)
        return self._engine.submit(
            lambda ctx: _run_update(ctx, client, self),
            type="system.update",
            title=Localized(code="op.system.update"),
            cancellable=True,
        )

    def submit_reset(self, *, preserve_secrets: bool) -> Operation:
        """Операция ``system.reset`` (третий класс опасности); подтверждение — интерфейс."""
        client = self._require_client()
        return self._engine.submit(
            lambda ctx: _run_reset(ctx, client, self, preserve_secrets=preserve_secrets),
            type="system.reset",
            title=Localized(code="op.system.reset"),
            cancellable=False,
        )

    def _require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    # --- шаг refresh: приложение без следов ``sbx`` ---------------------------

    def reset_app_state(self) -> list[str]:
        """Сбрасывает в приложении то, что жило в ``sbx``; возвращает сброшенные шаги."""
        changed: list[str] = []

        def mutate(data: Settings) -> None:
            state = parse_state(data.onboarding)
            # Только шаги, жившие в sbx; остальные статусы и флаги мастера не трогаются.
            for step in RESET_ONBOARDING_STEPS:
                item = state.steps[step]
                if item.status != "pending":
                    item.status = "pending"
                    item.at = None
                    changed.append(step)
            data.onboarding = state_to_settings(state)

        self._settings.update(mutate)
        # Порядок в ответе — как в перечне RESET_ONBOARDING_STEPS (контракт 10.52).
        return changed

    def reset_login_state(self) -> None:
        """Сброс сохранённой сессии входа (кеш состояния входа)."""
        if self._login_reset is not None:
            self._login_reset()

    def refresh_capabilities(self) -> None:
        """Переснятие снимка возможностей: версия ``sbx`` могла измениться.

        Сбой переснятия не ломает успешную операцию — возможности остаются
        прежними до следующего старта ядра.
        """
        if self._capabilities is None:
            return
        try:
            self._capabilities.discover(force=True)
        except Exception as error:
            _logger.warning("capability refresh failed: %s: %s", type(error).__name__, error)

    def invalidate_health(self) -> None:
        """Сброс кеша «Доктора» — единая точка для обработчиков операций."""
        self._health.invalidate()

    def publish(self, topic: str, data: Params) -> None:
        """Событие шины для открытых экранов; сбой публикации не роняет операцию."""
        if self._publish is None:
            return
        try:
            self._publish(topic, data)
        except Exception:
            _logger.exception("event publish failed: %s", topic)


# --- обработчики операций -----------------------------------------------------


def _step(code: str, **params: JsonValue) -> Localized:
    return Localized(code=code, params=params)


async def _run_logout(ctx: OperationContext, client: SbxApi, service: MaintenanceService) -> None:
    """``sbx logout --yes`` → проверка «нет входа» по ``sbx diagnose``."""
    try:
        await checkpoint(ctx)
        if service._demo:
            ctx.step("command", _step("step.logout.command"), OpStepStatus.SUCCEEDED)
            await ctx.log("demo mode: sbx logout is simulated")
            ctx.step(
                "verify",
                _step("step.logout.verify"),
                OpStepStatus.SUCCEEDED,
                detail={"signedOut": True},
            )
            await ctx.log("demo mode: sign-in state is simulated")
            return

        ctx.step("command", _step("step.logout.command"), OpStepStatus.RUNNING)
        await ctx.log("running sbx logout --yes (running sandboxes will stop)", LogLevel.WARNING)
        await _command(ctx, client, client.logout, what="logout")
        ctx.step("command", _step("step.logout.command"), OpStepStatus.SUCCEEDED)
        ctx.set_cancellable(False)
        await ctx.log("logout is done; the operation continues without cancellation")

        await checkpoint(ctx)
        # Кеш «Доктора» сбрасывается до проверки: иначе diagnose мог бы отдать
        # прежний отчёт (до пяти минут) и показать вход, которого уже нет.
        service.invalidate_health()
        ctx.step("verify", _step("step.logout.verify"), OpStepStatus.RUNNING)
        check = await asyncio.to_thread(_authentication_check, client)
        if check is None:
            # Проверки авторизации в отчёте нет — отсутствие проверки не сбой выхода.
            await ctx.log("authorization check is absent in diagnose; logout treated as done")
        elif check.status == "pass":
            ctx.step("verify", _step("step.logout.verify"), OpStepStatus.FAILED)
            await ctx.log("diagnose still reports an authenticated session", LogLevel.ERROR)
            raise CodeError(
                ErrorBody(
                    code=LOGOUT_FAILED_CODE,
                    params={"exitCode": None},
                    technical="authentication check still passes after logout",
                )
            )
        else:
            await ctx.log("sign-in state is verified: no authenticated session")
        ctx.step(
            "verify",
            _step("step.logout.verify"),
            OpStepStatus.SUCCEEDED,
            detail={"signedOut": True},
        )
        service.reset_login_state()
        service.publish(LOGOUT_TOPIC, {"reason": "system.logout"})
    finally:
        service.invalidate_health()


async def _run_update(ctx: OperationContext, client: SbxApi, service: MaintenanceService) -> None:
    """``sbx update --yes`` → ожидание демона → подтверждение версий."""
    try:
        await checkpoint(ctx)
        if service._demo:
            ctx.step("command", _step("step.update.command"), OpStepStatus.SUCCEEDED)
            await ctx.log("demo mode: sbx update is simulated")
            ctx.step("wait", _step("step.update.wait"), OpStepStatus.SUCCEEDED)
            ctx.step("verify", _step("step.update.verify"), OpStepStatus.SUCCEEDED)
            await ctx.log("demo mode: daemon readiness and versions are simulated")
            return

        ctx.step("command", _step("step.update.command"), OpStepStatus.RUNNING)
        await ctx.log(
            "running sbx update --yes (the daemon restarts and running sandboxes stop)",
            LogLevel.WARNING,
        )
        await _command(ctx, client, client.update, what="update")
        ctx.step("command", _step("step.update.command"), OpStepStatus.SUCCEEDED)
        ctx.set_cancellable(False)
        await ctx.log("update is done; the operation continues without cancellation")

        await checkpoint(ctx)
        ctx.step("wait", _step("step.update.wait"), OpStepStatus.RUNNING)
        waited = await wait_daemon_state(
            ctx,
            daemon_status_running(client),
            timeout_sec=service._wait_sec,
            slice_sec=service._wait_slice_sec,
        )
        if not waited.ready:
            ctx.step("wait", _step("step.update.wait"), OpStepStatus.FAILED)
            await ctx.log(f"daemon is not running after {service._wait_sec:.0f} s", LogLevel.ERROR)
            raise _not_ready(
                service._wait_sec,
                technical=f"daemon did not come up within {service._wait_sec:.0f} s after update",
            )
        ctx.step(
            "wait",
            _step("step.update.wait"),
            OpStepStatus.SUCCEEDED,
            detail={"attempts": waited.attempts},
        )
        await ctx.log(f"daemon is running after {waited.attempts} attempt(s)")

        await checkpoint(ctx)
        ctx.step("verify", _step("step.update.verify"), OpStepStatus.RUNNING)
        version = await asyncio.to_thread(client.version)
        ctx.step(
            "verify",
            _step("step.update.verify"),
            OpStepStatus.SUCCEEDED,
            detail={
                "clientVersion": version.client.version,
                "serverVersion": version.server.version,
            },
        )
        await ctx.log(
            f"versions after update: client {version.client.version}, "
            f"daemon {version.server.version}"
        )
        await asyncio.to_thread(service.refresh_capabilities)
    finally:
        service.invalidate_health()


async def _run_reset(
    ctx: OperationContext,
    client: SbxApi,
    service: MaintenanceService,
    *,
    preserve_secrets: bool,
) -> None:
    """``sbx reset --force`` → демон остановлен → приложение без следов ``sbx``."""
    try:
        await checkpoint(ctx)
        if service._demo:
            ctx.step("command", _step("step.reset.command"), OpStepStatus.SUCCEEDED)
            await ctx.log("demo mode: sbx reset is simulated")
            ctx.step("verify", _step("step.reset.verify"), OpStepStatus.SUCCEEDED)
            ctx.step("refresh", _step("step.reset.refresh"), OpStepStatus.SUCCEEDED)
            await ctx.log("demo mode: application refresh is simulated")
            return

        ctx.step("command", _step("step.reset.command"), OpStepStatus.RUNNING)
        await ctx.log(
            "running sbx reset --force"
            + (" --preserve-secrets" if preserve_secrets else "")
            + " (all sandbox state, templates, policy and secrets are removed)",
            LogLevel.WARNING,
        )
        await _command(ctx, client, client.reset, what="reset", preserve_secrets=preserve_secrets)
        ctx.step("command", _step("step.reset.command"), OpStepStatus.SUCCEEDED)

        await checkpoint(ctx)
        ctx.step("verify", _step("step.reset.verify"), OpStepStatus.RUNNING)
        stopped = await wait_daemon_state(
            ctx,
            version_stopped(client),
            timeout_sec=service._stop_verify_sec,
            slice_sec=service._wait_slice_sec,
        )
        verify_error: CodeError | None = None
        if not stopped.ready:
            ctx.step("verify", _step("step.reset.verify"), OpStepStatus.FAILED)
            await ctx.log("daemon is still running after reset", LogLevel.ERROR)
            verify_error = _not_ready(
                service._stop_verify_sec,
                technical=(
                    f"daemon did not stop within {service._stop_verify_sec:.0f} s after reset"
                ),
            )
        else:
            ctx.step("verify", _step("step.reset.verify"), OpStepStatus.SUCCEEDED)
            await ctx.log("daemon is stopped")

        # Сброс уже уничтожил состояние sbx: refresh приложения выполняется всегда,
        # успешна верификация или нет; иначе приложение считало бы окружение настроенным.
        await checkpoint(ctx)
        ctx.step("refresh", _step("step.reset.refresh"), OpStepStatus.RUNNING)
        steps_reset = await asyncio.to_thread(service.reset_app_state)
        # Кеш состояния входа: после сброса прежняя сессия входа недействительна.
        service.reset_login_state()
        for topic in RESET_TOPICS:
            service.publish(topic, {"reason": "system.reset"})
        await asyncio.to_thread(service.refresh_capabilities)
        # Подача операции запуска — из цикла событий: из потока двигатель не
        # планирует очередь, и запуск остался бы ждать чужого завершения.
        daemon_started = _start_daemon_after_reset(service)
        ctx.step(
            "refresh",
            _step("step.reset.refresh"),
            OpStepStatus.SUCCEEDED,
            # Список строк валиден как JsonValue; cast повторяет стиль client.py.
            detail={
                "stepsReset": cast(JsonValue, steps_reset),
                "daemonStarted": daemon_started,
            },
        )
        await ctx.log(
            f"application state refreshed: steps reset [{', '.join(steps_reset) or 'none'}]; "
            f"daemon start submitted: {daemon_started}"
        )
        if verify_error is not None:
            raise verify_error
    finally:
        service.invalidate_health()


# --- помощники ----------------------------------------------------------------


def _start_daemon_after_reset(service: MaintenanceService) -> bool:
    """Автозапуск демона после сброса: настройка включена — одна операция запуска.

    Операция идёт в тот же слот очереди ``settings`` — стартует после сброса;
    мастер первого запуска после неё доводит окружение до готовности.
    """
    if not service._settings.data.daemon_auto_start:
        return False
    service._daemon.submit("start")
    return True


async def _command(
    ctx: OperationContext,
    client: SbxApi,
    command: Callable[..., str],
    *,
    what: str,
    **kwargs: bool,
) -> None:
    """Команда адаптера в потоке с живым журналом; неуспех — код ``<what>.failed``.

    Вывод неудавшейся команды идёт в журнал операции строками ``ERROR`` и в
    ``output`` ошибки ограниченным фрагментом.
    """
    try:
        await call_cli(ctx, client, command, **kwargs)
    except SbxError as error:
        for line in error.body.output.splitlines():
            await ctx.log(line, LogLevel.ERROR)
        raise CodeError(
            ErrorBody(
                code=f"{what}.failed",
                params={"exitCode": error.body.params.get("exitCode")},
                technical=error.body.technical or f"sbx {what} failed",
                output=error.body.output,
            )
        ) from error


def _authentication_check(client: SbxApi) -> DiagnoseCheck | None:
    """Проверка ``authentication`` отчёта ``sbx diagnose``; проверки нет — ``None``."""
    report = client.diagnose()
    for check in report.checks:
        if check.id == AUTHENTICATION_CHECK_ID:
            return check
    return None


def _require_daemon_running(client: SbxApi) -> None:
    """Демон должен работать на подаче обновления; нет — ``daemon.not_running``."""
    try:
        version = client.version()
    except SbxError as error:
        _logger.info("daemon check before update failed: %s", error.body.code)
        raise CodeError(
            ErrorBody(
                code=NOT_RUNNING_CODE,
                technical="daemon state is unknown before update: sbx did not answer",
            )
        ) from error
    if version.server.state != "running":
        raise CodeError(
            ErrorBody(
                code=NOT_RUNNING_CODE,
                params={"state": version.server.state},
                technical=f"daemon is not running before update: {version.server.state}",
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


__all__ = [
    "AUTHENTICATION_CHECK_ID",
    "LOGOUT_FAILED_CODE",
    "LOGOUT_STEP_CODES",
    "LOGOUT_TOPIC",
    "RESET_FAILED_CODE",
    "RESET_ONBOARDING_STEPS",
    "RESET_STEP_CODES",
    "RESET_TOPICS",
    "UPDATE_FAILED_CODE",
    "UPDATE_STEP_CODES",
    "MaintenanceService",
]
