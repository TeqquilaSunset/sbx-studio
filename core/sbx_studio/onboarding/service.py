"""Служба мастера первого запуска и его операции (FR-ONB-01..08, FR-GEN-01).

Состояние шагов живёт в `settings.onboarding`; живые факты шагов — из кеша
«Доктора» (`HealthService.health`) и текущей библиотеки. Операции
`policy.apply` и `settings.apply` меняют внешнее состояние `sbx` командами
адаптера и пишут шаги и журнал через двигатель операций.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from pathlib import Path
from typing import Literal

from pydantic import JsonValue

from sbx_studio.diagnostics.health import EnvironmentHealth, HealthCheck, HealthService
from sbx_studio.library.service import LibraryService
from sbx_studio.onboarding.state import (
    ONBOARDING_STEPS,
    OnboardingState,
    next_step,
    parse_state,
    state_to_settings,
)
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation
from sbx_studio.ops.models import StepStatus as OpStepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.setup import settings_set_requires_restart
from sbx_studio.sbx.models import DiagnoseCheck, DiagnoseReport
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel, format_utc, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized
from sbx_studio.store.settings import LibraryRef, Settings, SettingsStore

_logger = logging.getLogger("sbx_studio.onboarding.service")

#: Разрешающий список настроек `settings.apply` для версии 0.1.
ALLOWED_SETTINGS_KEYS: frozenset[str] = frozenset({"telemetry.disabled"})
TELEMETRY_KEY = "telemetry.disabled"

#: Режим политики в тексте проверки `global-network-policy`: «initialized (deny-all)».
_POLICY_MODE_PATTERN = re.compile(r"initialized\s*\(([^)]+)\)", re.IGNORECASE)
_POLICY_NOT_INITIALIZED_MARKERS = (
    "not initialized",
    "uninitialized",
    "not configured",
    "no policy",
    "no global",
)
_POLICY_MODES = ("deny-all", "allow-all", "balanced")

#: Ожидание демона после сброса политики — страховка на случай медленного подъёма:
#: в пробе 16.12.2026 демон отвечал сразу после сброса (0,14-0,16 с).
DAEMON_WAIT_SEC = 60.0
DAEMON_WAIT_SLICE_SEC = 1.0

type SettingsValue = str | bool | int | float


# --- модели API ---------------------------------------------------------------


class OnboardingStepView(CamelModel):
    """Шаг мастера: статус из сохранённого состояния и живые факты шага."""

    id: str
    status: Literal["pending", "done", "skipped"]
    data: JsonValue


class OnboardingView(CamelModel):
    """Ответ мастера: состояние, первый незавершённый шаг и все шаги по порядку."""

    state: OnboardingState
    next_step: str | None
    steps: list[OnboardingStepView]


# --- служба -------------------------------------------------------------------


class OnboardingService:
    """Шаги мастера, его живые факты и операции настройки окружения."""

    def __init__(
        self,
        *,
        settings: SettingsStore,
        health: HealthService,
        library: LibraryService,
        client: SbxApi | None,
        engine: OperationEngine,
    ) -> None:
        self._settings = settings
        self._health = health
        self._library = library
        self._client = client
        self._engine = engine

    # --- состояние ---

    def state(self) -> OnboardingState:
        """Текущее состояние мастера из настроек."""
        return parse_state(self._settings.data.onboarding)

    def set_step(
        self, step_id: str, status: Literal["pending", "done", "skipped"]
    ) -> OnboardingState:
        """Меняет статус шага; неизвестный шаг — ``onboarding.step_unknown``."""
        if step_id not in ONBOARDING_STEPS:
            raise _step_unknown(step_id)
        saved: list[OnboardingState] = []

        def mutate(data: Settings) -> None:
            state = parse_state(data.onboarding)
            state.started = True
            step = state.steps[step_id]
            step.status = status
            step.at = None if status == "pending" else format_utc(utcnow())
            saved.append(state)
            data.onboarding = state_to_settings(state)

        self._settings.update(mutate)
        return saved[0]

    def finish(self, *, skipped: bool) -> OnboardingState:
        """Завершает мастер; при ``skipped`` оставшиеся шаги — ``skipped``."""
        now = format_utc(utcnow())
        saved: list[OnboardingState] = []

        def mutate(data: Settings) -> None:
            state = parse_state(data.onboarding)
            state.started = True
            state.completed = True
            state.completed_at = now
            if skipped:
                for step_id in ONBOARDING_STEPS:
                    step = state.steps[step_id]
                    if step.status == "pending":
                        step.status = "skipped"
                        step.at = now
            saved.append(state)
            data.onboarding = state_to_settings(state)

        self._settings.update(mutate)
        return saved[0]

    def create_library(self, path: Path) -> LibraryRef:
        """Создаёт стартовую библиотеку в пустой папке и делает её текущей."""
        info = self._library.create_library(path)
        info = self._library.set_current(info.id)
        self._health.invalidate()
        return LibraryRef(id=info.id, name=info.name, path=info.path)

    async def view(self) -> OnboardingView:
        """Состояние мастера с живыми фактами шагов из кеша «Доктора»."""
        state = self.state()
        report = await self._health.health()
        checks = {check.id: check for check in report.checks}
        diagnose = self._health.latest_diagnose()
        data: dict[str, JsonValue] = {
            "sbx": _sbx_data(report),
            "install": _virtualization_data(checks.get("virtualization")),
            "login": _auth_data(checks.get("auth"), diagnose),
            "policy": _policy_data(checks.get("policy"), diagnose),
            "telemetry": _telemetry_data(checks.get("telemetry")),
            "library": self._library_data(),
            "image": self._image_data(),
        }
        steps = [
            OnboardingStepView(
                id=step,
                status=state.steps[step].status,
                data=data.get(step),
            )
            for step in ONBOARDING_STEPS
        ]
        return OnboardingView(state=state, next_step=next_step(state), steps=steps)

    # --- операции ---

    async def submit_policy_apply(self) -> Operation:
        """Операция ``policy.apply``: привести глобальную политику к ``deny-all``."""
        client = self._client
        return self._engine.submit(
            lambda ctx: _run_policy_apply(ctx, client, self._health),
            type="policy.apply",
            title=Localized(code="op.policy.apply"),
            cancellable=True,
        )

    async def submit_settings_apply(self, key: str, value: SettingsValue) -> Operation:
        """Операция ``settings.apply``: установить настройку `sbx` из разрешённого списка."""
        if key not in ALLOWED_SETTINGS_KEYS:
            raise _key_not_allowed(key)
        client = self._client
        return self._engine.submit(
            lambda ctx: _run_settings_apply(ctx, client, self._health, key, value),
            type="settings.apply",
            title=Localized(code="op.settings.apply", params={"key": key}),
            object=key,
            cancellable=True,
        )

    async def submit_telemetry_disable(self) -> Operation:
        """Отключить телеметрию ``sbx`` через ``settings.apply``."""
        return await self.submit_settings_apply(TELEMETRY_KEY, True)

    # --- живые факты шагов ---

    def _library_data(self) -> JsonValue:
        try:
            library = self._library.current()
        except CodeError:
            return {"connected": False, "id": None, "name": None}
        return {"connected": True, "id": library.id, "name": library.name}

    def _image_data(self) -> JsonValue:
        try:
            count = len(self._library.current().list_documents("image"))
        except (CodeError, OSError):
            count = 0
        return {"count": count}


# --- разбор живых фактов ------------------------------------------------------


def _step_unknown(step_id: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="onboarding.step_unknown",
            params={"step": step_id},
            technical=f"unknown onboarding step: {step_id}",
        )
    )


def _key_not_allowed(key: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="settings.key_not_allowed",
            params={"key": key},
            technical=f"setting {key!r} is not in the allow list for version 0.1",
        )
    )


def _sbx_data(report: EnvironmentHealth) -> JsonValue:
    sbx = report.sbx
    if sbx is None:
        return {
            "found": False,
            "path": None,
            "clientVersion": None,
            "verified": False,
            "verifiedRange": None,
        }
    return {
        "found": sbx.found,
        "path": sbx.path,
        "clientVersion": sbx.client_version,
        "verified": sbx.verified,
        "verifiedRange": sbx.verified_range,
    }


def _diagnose_check(report: DiagnoseReport | None, check_id: str) -> DiagnoseCheck | None:
    if report is None:
        return None
    for check in report.checks:
        if check.id == check_id:
            return check
    return None


def _virtualization_data(check: HealthCheck | None) -> JsonValue:
    if check is None:
        return None
    if check.status == "ok":
        return True
    if check.status == "fail":
        return False
    return None


def _auth_data(check: HealthCheck | None, report: DiagnoseReport | None) -> JsonValue:
    raw = _diagnose_check(report, "authentication")
    if raw is not None:
        if raw.status == "pass":
            return "authenticated"
        if raw.status in ("warn", "fail"):
            return "not_authenticated"
    if check is not None:
        if check.status == "ok":
            return "authenticated"
        if check.status in ("warn", "fail"):
            return "not_authenticated"
    return "unknown"


def _policy_data(check: HealthCheck | None, report: DiagnoseReport | None) -> JsonValue:
    raw = _diagnose_check(report, "global-network-policy")
    if raw is not None and raw.message:
        return policy_mode_from_message(raw.message)
    if check is not None:
        if check.status == "ok":
            return "deny-all"
        if check.detail.code == "health.detail.policy_not_deny_all":
            return "not_deny_all"
    return "unknown"


def policy_mode_from_message(message: str) -> str:
    """Режим из текста проверки ``global-network-policy`` (7.3, проба v0.56)."""
    text = message.strip()
    lower = text.lower()
    match = _POLICY_MODE_PATTERN.search(text)
    if match is not None:
        mode = match.group(1).strip()
        if mode:
            return mode
    if any(marker in lower for marker in _POLICY_NOT_INITIALIZED_MARKERS):
        return "not_initialized"
    for mode in _POLICY_MODES:
        if mode in lower:
            return mode
    return lower or "unknown"


def _telemetry_data(check: HealthCheck | None) -> JsonValue:
    disabled: bool | None
    if check is None:
        disabled = None
    elif check.status == "ok":
        disabled = True
    elif check.status == "warn":
        disabled = False
    else:
        disabled = None
    return {"disabled": disabled}


# --- обработчики операций -----------------------------------------------------


def _step(code: str, **params: JsonValue) -> Localized:
    return Localized(code=code, params=params)


async def _checkpoint(ctx: OperationContext) -> None:
    if ctx.cancel.is_set():
        raise asyncio.CancelledError


async def _log_output(ctx: OperationContext, output: str) -> None:
    for line in output.splitlines():
        if line.strip():
            await ctx.log(line)


async def _wait_daemon(ctx: OperationContext, client: SbxApi) -> None:
    """Ждёт, пока демон ответит после перезапуска; отменяем на каждом такте."""
    deadline = time.monotonic() + DAEMON_WAIT_SEC
    attempts = 0
    while True:
        await _checkpoint(ctx)
        attempts += 1
        try:
            version = await asyncio.to_thread(client.version)
        except SbxError as error:
            _logger.info("daemon not ready after reset: %s", error.body.code)
        else:
            if version.server.state == "running":
                await ctx.log(f"daemon is running again after {attempts} attempt(s)")
                return
        if time.monotonic() >= deadline:
            await ctx.log("daemon did not come back after the policy reset", LogLevel.ERROR)
            raise CodeError(
                ErrorBody(
                    code="onboarding.daemon_not_ready",
                    params={"seconds": int(DAEMON_WAIT_SEC)},
                    technical=f"daemon is not running {DAEMON_WAIT_SEC:.0f} s after policy reset",
                )
            )
        await asyncio.sleep(DAEMON_WAIT_SLICE_SEC)


def _require_client(client: SbxApi | None) -> SbxApi:
    if client is None:
        raise SbxError(
            "sbx.start_failed", {"reason": "client unavailable"}, "sbx client is unavailable"
        )
    return client


def _diagnose(client: SbxApi) -> DiagnoseReport:
    return client.diagnose()


async def _run_policy_apply(
    ctx: OperationContext, client: SbxApi | None, health: HealthService
) -> None:
    """Проверка политики → (сброс) → инициализация deny-all → повторная проверка."""
    await _checkpoint(ctx)
    source = _require_client(client)
    ctx.step("check", _step("step.policy.check"), OpStepStatus.RUNNING)
    report = await asyncio.to_thread(_diagnose, source)
    check = _diagnose_check(report, "global-network-policy")
    if check is None:
        ctx.step("check", _step("step.policy.check"), OpStepStatus.FAILED)
        await ctx.log("diagnose report has no global-network-policy check", LogLevel.ERROR)
        raise CodeError(
            ErrorBody(
                code="onboarding.policy_not_applied",
                params={"mode": "unknown"},
                technical="diagnose has no global-network-policy check",
            )
        )
    mode = policy_mode_from_message(check.message)
    await ctx.log(f"global network policy: {mode} ({check.status}: {check.message})")
    ctx.step(
        "check",
        _step("step.policy.check"),
        OpStepStatus.SUCCEEDED,
        detail={"mode": mode},
    )
    if mode == "deny-all":
        await ctx.log("global network policy is already deny-all; nothing to change")
        return

    await _checkpoint(ctx)
    if mode != "not_initialized":
        ctx.step("reset", _step("step.policy.reset"), OpStepStatus.RUNNING)
        await ctx.log(
            f"policy mode is {mode}; running sbx policy reset --force "
            "(the daemon restarts and running sandboxes stop)"
        )
        output = await asyncio.to_thread(source.policy_reset, force=True)
        await _log_output(ctx, output)
        ctx.step("reset", _step("step.policy.reset"), OpStepStatus.SUCCEEDED)
        # Сброс останавливает демона; обычно следующая команда поднимает его сама,
        # но на медленной машине init может опережать готовность демона.
        ctx.step("wait", _step("step.policy.wait"), OpStepStatus.RUNNING)
        await _wait_daemon(ctx, source)
        ctx.step("wait", _step("step.policy.wait"), OpStepStatus.SUCCEEDED)

    await _checkpoint(ctx)
    ctx.step("init", _step("step.policy.init"), OpStepStatus.RUNNING)
    await ctx.log("running sbx policy init deny-all")
    output = await asyncio.to_thread(source.policy_init, "deny-all")
    await _log_output(ctx, output)
    ctx.step("init", _step("step.policy.init"), OpStepStatus.SUCCEEDED)

    await _checkpoint(ctx)
    ctx.step("verify", _step("step.policy.verify"), OpStepStatus.RUNNING)
    verified = await asyncio.to_thread(_diagnose, source)
    verified_check = _diagnose_check(verified, "global-network-policy")
    verified_mode = (
        policy_mode_from_message(verified_check.message)
        if verified_check is not None
        else "unknown"
    )
    if verified_check is None or verified_mode != "deny-all":
        ctx.step(
            "verify",
            _step("step.policy.verify"),
            OpStepStatus.FAILED,
            detail={"mode": verified_mode},
        )
        await ctx.log(
            f"policy verification failed: expected deny-all, got {verified_mode}",
            LogLevel.ERROR,
        )
        raise CodeError(
            ErrorBody(
                code="onboarding.policy_not_applied",
                params={"mode": verified_mode},
                technical=f"global network policy after apply is {verified_mode}",
            )
        )
    ctx.step(
        "verify",
        _step("step.policy.verify"),
        OpStepStatus.SUCCEEDED,
        detail={"mode": verified_mode},
    )
    await ctx.log("global network policy is deny-all")
    health.invalidate()


async def _run_settings_apply(
    ctx: OperationContext,
    client: SbxApi | None,
    health: HealthService,
    key: str,
    value: SettingsValue,
) -> None:
    """Применяет настройку из разрешающего списка; перезапуск демона — замечанием."""
    await _checkpoint(ctx)
    if key not in ALLOWED_SETTINGS_KEYS:
        await ctx.log(f"setting {key} is not allowed in version 0.1", LogLevel.ERROR)
        raise _key_not_allowed(key)
    source = _require_client(client)
    ctx.step("set", _step("step.settings.set", key=key), OpStepStatus.RUNNING)
    await ctx.log(f"running sbx settings set {key} {_format_value(value)}")
    output = await asyncio.to_thread(source.settings_set, key, value)
    await _log_output(ctx, output)
    requires_restart = settings_set_requires_restart(output)
    if requires_restart:
        await ctx.log(
            "daemon restart required to apply setting; running sandboxes will stop",
            LogLevel.WARNING,
        )
        ctx.step(
            "set",
            _step("step.settings.set", key=key),
            OpStepStatus.SUCCEEDED,
            detail={"key": key, "requiresRestart": True},
        )
        ctx.step(
            "restart",
            _step("step.settings.restart"),
            OpStepStatus.SKIPPED,
            detail={"requiresRestart": True},
        )
    else:
        ctx.step(
            "set",
            _step("step.settings.set", key=key),
            OpStepStatus.SUCCEEDED,
            detail={"key": key, "requiresRestart": False},
        )
    health.invalidate()


def _format_value(value: SettingsValue) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


__all__ = [
    "ALLOWED_SETTINGS_KEYS",
    "TELEMETRY_KEY",
    "OnboardingService",
    "OnboardingStepView",
    "OnboardingView",
    "SettingsValue",
    "policy_mode_from_message",
]
