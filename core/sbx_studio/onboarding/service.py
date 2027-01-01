"""Служба мастера первого запуска и его операции (FR-ONB-01..11, FR-GEN-01).

Состояние шагов живёт в `settings.onboarding`; живые факты шагов — из кеша
«Доктора» (`HealthService.health`) и текущей библиотеки. Операции
`policy.apply`, `settings.apply`, `system.ssh_setup` и `system.ssh_remove`
меняют внешнее состояние `sbx` командами адаптера и пишут шаги и журнал через
двигатель операций.
"""

from __future__ import annotations

import asyncio
import logging
import threading
from pathlib import Path
from typing import TYPE_CHECKING, Literal

from pydantic import JsonValue

from sbx_studio.diagnostics.daemon import version_running
from sbx_studio.diagnostics.health import EnvironmentHealth, HealthCheck, HealthService
from sbx_studio.diagnostics.policy_mode import NOT_INITIALIZED, policy_mode_from_message
from sbx_studio.library.service import LibraryInfo, LibraryService
from sbx_studio.network.policy_mode import PolicyInitCodes, run_policy_init
from sbx_studio.onboarding.state import (
    ONBOARDING_STEPS,
    OnboardingState,
    next_step,
    parse_state,
    state_to_settings,
    steps_for_mode,
)
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation
from sbx_studio.ops.models import StepStatus as OpStepStatus
from sbx_studio.pipeline.runtime import call_cli
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.setup import settings_set_requires_restart
from sbx_studio.sbx.models import DiagnoseCheck, DiagnoseReport
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel, format_utc, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized
from sbx_studio.store.settings import LibraryRef, Settings, SettingsStore

if TYPE_CHECKING:
    from sbx_studio.profiles.service import ProfileService
    from sbx_studio.providers.service import ProviderService

_logger = logging.getLogger("sbx_studio.onboarding.service")

#: Разрешающий список настроек `settings.apply` для версии 0.1.
ALLOWED_SETTINGS_KEYS: frozenset[str] = frozenset({"telemetry.disabled"})
TELEMETRY_KEY = "telemetry.disabled"

#: Каталог стартовой библиотеки режима сотрудника внутри каталога данных (10.83).
EMPLOYEE_LIBRARY_DIRNAME = "library"

#: Заголовки шагов `policy.apply` мастера — те же коды, что были до общего
#: обработчика (T-3.2.4); шаг `check` мастер делает сам.
_POLICY_APPLY_TITLES: dict[str, str] = {
    "check": "step.policy.check",
    "reset": "step.policy.reset",
    "wait": "step.policy.wait",
    "init": "step.policy.init",
    "verify": "step.policy.verify",
}

#: Коды ошибок мастера: проверка и готовность демона — свои (`onboarding.*`),
#: сбои самих команд сброса и инициализации доходят от CLI как есть (как раньше).
_POLICY_APPLY_CODES = PolicyInitCodes(
    reset_failed=None,
    daemon_not_ready="onboarding.daemon_not_ready",
    init_failed=None,
    verify_failed="onboarding.policy_not_applied",
)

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
        profiles: ProfileService | None = None,
        providers: ProviderService | None = None,
        data_dir: Path | None = None,
    ) -> None:
        self._settings = settings
        self._health = health
        self._library = library
        self._client = client
        self._engine = engine
        self._profiles = profiles
        self._providers = providers
        # Каталог данных: стартовая библиотека режима сотрудника по умолчанию
        # лежит рядом с settings.json (10.83); параметр — для явной передачи.
        self._data_dir = data_dir if data_dir is not None else settings.path.parent
        self._ensure_lock = threading.Lock()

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
        self.ensure_employee_library()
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

    def ensure_employee_library(self) -> LibraryInfo | None:
        """Режим сотрудника: стартовая библиотека создаётся сама, если подключённых нет.

        Библиотека появляется в ``<каталог данных>/library`` — рядом с
        ``settings.json`` по конвенции демо-библиотеки (10.12) — без вопроса
        пользователя (FR-ONB-12). В полном режиме и при любой уже подключённой
        библиотеке (в том числе выбранной пользователем) ничего не меняется.
        Ошибка создания не роняет приложение и мастер: пишется в журнал,
        подключённых библиотек не прибавляется (живой факт — ``connected: false``,
        сохранение хранилища вернёт кодированную ошибку).
        """
        with self._ensure_lock:
            if not self._settings.data.simple_interface:
                return None
            if self._settings.data.libraries:
                return None
            root = self._data_dir / EMPLOYEE_LIBRARY_DIRNAME
            try:
                info = self._library.create_library(root)
            except (CodeError, OSError) as error:
                code = error.body.code if isinstance(error, CodeError) else type(error).__name__
                _logger.warning("employee starter library was not created: %s", code)
                return None
            self._health.invalidate()
            _logger.info("employee starter library created: %s", info.id)
            return info

    def create_library(self, path: Path) -> LibraryRef:
        """Создаёт стартовую библиотеку в пустой папке и делает её текущей."""
        info = self._library.create_library(path)
        info = self._library.set_current(info.id)
        self._health.invalidate()
        return LibraryRef(id=info.id, name=info.name, path=info.path)

    async def view(self) -> OnboardingView:
        """Состояние мастера с живыми фактами шагов из кеша «Доктора».

        Шаги отдаются по составу текущего режима (`steps_for_mode`): полный
        режим — десять шагов, режим сотрудника — пять (FR-ONB-12); статусы
        хранятся общим словарём в `settings.onboarding`. Перед чтением фактов
        в режиме сотрудника создаётся стартовая библиотека, если её ещё нет
        (`ensure_employee_library`).
        """
        await asyncio.to_thread(self.ensure_employee_library)
        state = self.state()
        mode_steps = steps_for_mode(self._settings.data.simple_interface)
        report = await self._health.health()
        checks = {check.id: check for check in report.checks}
        diagnose = self._health.latest_diagnose()
        images = self._image_count()
        data: dict[str, JsonValue] = {
            "sbx": _sbx_data(report),
            "install": _virtualization_data(checks.get("virtualization")),
            "login": _auth_data(checks.get("auth"), diagnose),
            "ssh": _ssh_data(checks.get("ssh")),
            "policy": _policy_data(checks.get("policy"), diagnose),
            "telemetry": _telemetry_data(checks.get("telemetry")),
            "library": self._library_data(),
            "image": {"count": images},
            "key": await self._key_data(),
            "profile": {"profiles": self._profile_count(), "images": images},
        }
        if "store" in mode_steps:
            data["store"] = self._store_data()
        steps = [
            OnboardingStepView(
                id=step,
                status=state.steps[step].status,
                data=data.get(step),
            )
            for step in mode_steps
        ]
        return OnboardingView(state=state, next_step=next_step(state, mode_steps), steps=steps)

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

    async def submit_ssh_setup(self) -> Operation:
        """Операция ``system.ssh_setup``: ``sbx setup ssh`` → проверка ``ssh`` «Доктора»."""
        client = self._require_ssh_client()
        return self._engine.submit(
            lambda ctx: _run_ssh_setup(ctx, client, self._health),
            type="system.ssh_setup",
            title=Localized(code="op.system.ssh_setup"),
            cancellable=True,
        )

    async def submit_ssh_remove(self) -> Operation:
        """Операция ``system.ssh_remove``: ``sbx setup ssh remove`` → проверка ``ssh``."""
        client = self._require_ssh_client()
        return self._engine.submit(
            lambda ctx: _run_ssh_remove(ctx, client, self._health),
            type="system.ssh_remove",
            title=Localized(code="op.system.ssh_remove"),
            cancellable=True,
        )

    def _require_ssh_client(self) -> SbxApi:
        if self._client is None:
            raise _no_sbx()
        return self._client

    # --- живые факты шагов ---

    def _library_data(self) -> JsonValue:
        try:
            library = self._library.current()
        except CodeError:
            return {"connected": False, "id": None, "name": None}
        return {"connected": True, "id": library.id, "name": library.name}

    def _image_count(self) -> int:
        try:
            return len(self._library.current().list_documents("image"))
        except (CodeError, OSError):
            return 0

    def _store_data(self) -> JsonValue:
        """Живой факт шага «Хранилище»: сколько хранилищ подключено в библиотеке."""
        try:
            return {"count": len(self._library.current().list_documents("store"))}
        except (CodeError, OSError):
            return {"count": 0}

    def _profile_count(self) -> int:
        if self._profiles is None:
            return 0
        try:
            return self._profiles.count()
        except (CodeError, OSError):
            return 0

    async def _key_data(self) -> JsonValue:
        """Провайдеры библиотеки и наличие ключа у каждого (FR-ONB-09).

        Список читает ``ProviderService.views()`` — вызов CLI ``secret ls``,
        поэтому вне цикла событий. Нет службы (не собрана), текущей библиотеки
        или провайдеров — пустой список; ошибки чтения библиотеки мастер не
        ломают. Без клиента ``sbx`` служба отдаёт ``keyPresent: null``.
        """
        providers = self._providers
        if providers is None:
            return {"providers": [], "total": 0, "withKey": 0}
        try:
            views = await asyncio.to_thread(providers.views)
        except (CodeError, OSError):
            return {"providers": [], "total": 0, "withKey": 0}
        items: list[JsonValue] = [
            {"name": view.name, "title": view.title, "keyPresent": view.key_present}
            for view in views
        ]
        with_key = sum(1 for view in views if view.key_present is True)
        return {"providers": items, "total": len(items), "withKey": with_key}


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


def _ssh_data(check: HealthCheck | None) -> JsonValue:
    """Настроен ли SSH-клиент: строка ``ssh`` «Доктора» в статусе ``ok``."""
    return {"configured": check is not None and check.status == "ok"}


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


def _require_client(client: SbxApi | None) -> SbxApi:
    if client is None:
        raise SbxError(
            "sbx.start_failed", {"reason": "client unavailable"}, "sbx client is unavailable"
        )
    return client


def _no_sbx() -> CodeError:
    return CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))


def _require_ssh_source(client: SbxApi | None) -> SbxApi:
    if client is None:
        raise _no_sbx()
    return client


def _diagnose(client: SbxApi) -> DiagnoseReport:
    return client.diagnose()


async def _run_policy_apply(
    ctx: OperationContext, client: SbxApi | None, health: HealthService
) -> None:
    """Проверка политики → (сброс) → инициализация deny-all → повторная проверка.

    Шаги после ``check`` — общий обработчик смены режима (T-3.2.4, 10.58);
    заголовки шагов и коды ошибок мастера сохранены. Готовность демона, как и
    раньше, опрашивается по ``sbx version --json`` — источнику строк «Доктора».
    """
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
    if mode != NOT_INITIALIZED:
        await ctx.log(f"policy mode is {mode}; running sandboxes will stop")
    await run_policy_init(
        ctx,
        source,
        "deny-all",
        titles=_POLICY_APPLY_TITLES,
        codes=_POLICY_APPLY_CODES,
        reset_first=mode != NOT_INITIALIZED,
        daemon_ready=version_running,
        invalidate=health.invalidate,
    )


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


async def _ssh_health_status(health: HealthService) -> str:
    """Статус строки ``ssh`` «Доктора» после сброса кеша: ``ok`` — настроено."""
    health.invalidate()
    report = await health.health()
    for check in report.checks:
        if check.id == "ssh":
            return check.status
    return "unknown"


async def _run_ssh_setup(
    ctx: OperationContext, client: SbxApi | None, health: HealthService
) -> None:
    """Настройка SSH: ``sbx setup ssh`` → проверка ``ssh`` «Доктора» в статусе ``ok``."""
    await _checkpoint(ctx)
    source = _require_ssh_source(client)
    ctx.step("setup", _step("step.system.setup"), OpStepStatus.RUNNING)
    await ctx.log("running sbx setup ssh")
    await call_cli(ctx, source, source.setup_ssh)
    ctx.step("setup", _step("step.system.setup"), OpStepStatus.SUCCEEDED)

    await _checkpoint(ctx)
    ctx.step("verify", _step("step.system.verify"), OpStepStatus.RUNNING)
    status = await _ssh_health_status(health)
    if status != "ok":
        ctx.step(
            "verify",
            _step("step.system.verify"),
            OpStepStatus.FAILED,
            detail={"status": status},
        )
        await ctx.log(
            f"SSH configuration verification failed: check status is {status}", LogLevel.ERROR
        )
        raise CodeError(
            ErrorBody(
                code="system.ssh_setup_failed",
                params={"status": status},
                technical=f"SSH client check status after setup is {status}",
            )
        )
    ctx.step(
        "verify",
        _step("step.system.verify"),
        OpStepStatus.SUCCEEDED,
        detail={"status": status},
    )
    await ctx.log("SSH client configuration is configured")


async def _run_ssh_remove(
    ctx: OperationContext, client: SbxApi | None, health: HealthService
) -> None:
    """Отмена настройки SSH: ``sbx setup ssh remove`` → проверка ``ssh`` явно не ``ok``.

    Статус ``unknown`` (строка не проверена или отсутствует) успехом не считается:
    подтвердить снятие настройки нельзя.
    """
    await _checkpoint(ctx)
    source = _require_ssh_source(client)
    ctx.step("remove", _step("step.system.remove"), OpStepStatus.RUNNING)
    await ctx.log("running sbx setup ssh remove")
    await call_cli(ctx, source, source.remove_ssh)
    ctx.step("remove", _step("step.system.remove"), OpStepStatus.SUCCEEDED)

    await _checkpoint(ctx)
    ctx.step("verify", _step("step.system.verify"), OpStepStatus.RUNNING)
    status = await _ssh_health_status(health)
    if status in {"ok", "unknown"}:
        ctx.step(
            "verify",
            _step("step.system.verify"),
            OpStepStatus.FAILED,
            detail={"status": status},
        )
        await ctx.log(f"SSH configuration removal failed: check status is {status}", LogLevel.ERROR)
        raise CodeError(
            ErrorBody(
                code="system.ssh_remove_failed",
                params={"status": status},
                technical=f"SSH client check status after removal is {status}",
            )
        )
    ctx.step(
        "verify",
        _step("step.system.verify"),
        OpStepStatus.SUCCEEDED,
        detail={"status": status},
    )
    await ctx.log(f"SSH client configuration is removed (check status: {status})")


__all__ = [
    "ALLOWED_SETTINGS_KEYS",
    "EMPLOYEE_LIBRARY_DIRNAME",
    "TELEMETRY_KEY",
    "OnboardingService",
    "OnboardingStepView",
    "OnboardingView",
    "SettingsValue",
    "policy_mode_from_message",
]
