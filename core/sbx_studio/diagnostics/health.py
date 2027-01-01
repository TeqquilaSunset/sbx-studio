"""Служба состояния окружения «Доктора» (FR-DIA-01, таблица 6.6; ядро T-2.1.12).

Провайдеры проверок собирает ``build_providers`` — в порядке таблицы 6.6.
``HealthService`` сводит их в отчёт: кеш на 5 минут (4.5.7), single-flight
(параллельные запросы ждут одно вычисление), таймаут на провайдера. Сетевые
пробы (реестр Docker Hub) идут только при явном обновлении (``refresh``);
чтение без свежего кеша считает отчёт без сети — строка ``registry`` остаётся
``unknown`` с действием «проверить снова».

Сбой одного провайдера не рушит отчёт: строка получает ``unknown`` с кодом
``health.check.failed`` и параметром ``reason`` (класс исключения). Без
``sbx`` (клиента нет) зависящие от CLI строки — ``unknown`` с кодом
``health.check.no_sbx``. В демо-режиме всё идёт по записям ``FakeSbx``,
сетевых проб нет (NFR-PKG-05).

Отчёт ``sbx diagnose --json`` отдаётся без потерь (FR-DIA-02) и кешируется
на те же 5 минут.
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import shutil
import threading
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Literal, cast

from pydantic import Field, JsonValue

from sbx_studio.company.compare import (
    applied_has_sbx,
    divergence_fields,
    policy_mode_from_report,
)
from sbx_studio.diagnostics.certs_check import (
    inspect_certificates,
    names_by_status,
    worst_status,
)
from sbx_studio.diagnostics.daemon_logs import (
    DaemonLogTail,
    clamp_tail_lines,
    daemon_tail_unavailable,
    numbered_tail,
    read_daemon_log_tail,
)
from sbx_studio.diagnostics.log_level import (
    GENERAL_CATEGORY,
    HEALTH_DETAIL_CODE,
    HEALTH_PROBLEM_CODE,
    HEALTH_SKIPPED_CODE,
    PROXY_CATEGORY,
)
from sbx_studio.diagnostics.policy_mode import POLICY_MODES, policy_mode_from_message
from sbx_studio.diagnostics.ports import BuilderStatusProvider, ServerPasswordProvider
from sbx_studio.library.service import LibraryService
from sbx_studio.library.validate import WARNING_CODES, ValidationResult
from sbx_studio.pipeline.service import CHECK_SANDBOX_PREFIX, SANDBOX_PREFIX
from sbx_studio.sandboxes.ports import port_in_use
from sbx_studio.sbx.capabilities import Capabilities, CapabilitySnapshot
from sbx_studio.sbx.capability_table import VERIFIED_MAX, VERIFIED_MIN, is_verified, parse_version
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import DaemonStatus, SettingEntry
from sbx_studio.sbx.models import (
    DiagnoseCheck,
    DiagnoseReport,
    SandboxSummary,
    VersionInfo,
)
from sbx_studio.shared.models import CamelModel, UtcDateTime, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized, Params
from sbx_studio.store.settings import SettingsStore

_logger = logging.getLogger("sbx_studio.diagnostics.health")

#: Жизнь отчёта в кеше: «Доктор» кешируется на 5 минут (4.5.7).
HEALTH_TTL_SEC = 300.0

#: Таймаут одного провайдера: зависшая проверка не держит весь отчёт.
PROVIDER_TIMEOUT_SEC = 30.0

#: Порог свободного места для сборки, байтов: 20 ГиБ — допущение (числа в
#: документах нет; объём под образы сборки), меняем осознанно.
DISK_BUILD_MIN_BYTES = 20 * 1024**3

#: Диапазон проверенных версий CLI (CH-19) — из таблицы возможностей; строкой
#: идёт в SbxHealth.verified_range.
VERIFIED_RANGE = (
    f"{VERIFIED_MIN[0]}.{VERIFIED_MIN[1]}.{VERIFIED_MIN[2]}"
    f"-{VERIFIED_MAX[0]}.{VERIFIED_MAX[1]}.{VERIFIED_MAX[2]}"
)

#: Системная песочница сборщика и префикс сборочных песочниц: имя сборщика —
#: часть контракта CLI (7.3); прочие ``sbx-kit-*`` после сборки считаются
#: оставшимися (таблица 6.6). Правило уточняется, когда появится ``sbx df``.
BUILDER_SANDBOX_NAME = "sbx-kit-builder"
BUILD_SANDBOX_PREFIX = "sbx-kit-"

#: Адрес пробы реестра Docker Hub (7.5): неавторизованный запрос отвечает 401.
REGISTRY_URL = "https://registry-1.docker.io/v2/"

CheckStatus = Literal["ok", "warn", "fail", "unknown", "skipped"]


# --- модели API (camelCase; контракт — раздел «Маршруты и сборка») ----------


class HealthAction(CamelModel):
    """Действие исправления: стабильный код; маршрут или обработчик знает интерфейс."""

    code: str
    params: Params


class HealthCheck(CamelModel):
    """Строка проверки: статус, значение или пояснение, проблема и действие.

    ``detail`` — значение в норме или пояснение; ``problem`` — что не в норме;
    ``diagnoseId`` — идентификатор проверки ``sbx diagnose``, если строка
    основана на ней. Все поля присутствуют в ответе всегда: без значений по
    умолчанию схема API делает их обязательными для клиента.
    """

    id: str
    status: CheckStatus
    detail: Localized
    problem: Localized | None
    action: HealthAction | None
    diagnose_id: str | None


class HealthSummary(CamelModel):
    """Число строк по статусам; сходится с длиной ``checks``."""

    ok: int
    warn: int
    fail: int
    unknown: int
    skipped: int


class SbxHealth(CamelModel):
    """Сведения об установленном ``sbx``; не найден — ``found=False``."""

    found: bool
    path: str | None
    client_version: str | None
    daemon_state: str | None
    daemon_version: str | None
    verified: bool
    verified_range: str | None


class EnvironmentHealth(CamelModel):
    """Отчёт «Доктора»: снимок ``sbx``, строки проверок и сводка."""

    checked_at: UtcDateTime
    cached: bool
    sbx: SbxHealth | None
    checks: list[HealthCheck]
    summary: HealthSummary


class DiagnoseCheckOut(CamelModel):
    """Проверка отчёта ``sbx diagnose --json``: тексты CLI без изменений."""

    id: str
    name: str
    status: str
    message: str
    detail: str
    hint: str


class DiagnoseSummaryOut(CamelModel):
    """Сводка отчёта диагностики; ключ CLI — ``pass`` (зарезервированное слово)."""

    passed: int = Field(alias="pass")
    warn: int
    fail: int
    skip: int


class DiagnoseReportOut(CamelModel):
    """Отчёт ``sbx diagnose --json`` без потерь плюс момент проверки."""

    checks: list[DiagnoseCheckOut]
    summary: DiagnoseSummaryOut
    checked_at: UtcDateTime


# --- источники данных и их итоги ---------------------------------------------


@dataclass(frozen=True)
class RegistryOutcome:
    """Итог сетевой пробы реестра: ``ok``, ``proxy`` (канал), ``network``, ``unexpected``."""

    status: str
    http_status: int | None = None


@dataclass(frozen=True)
class StoreHealth:
    """Сведения одного подключённого хранилища для строки «Доктора»."""

    id: str
    title: str
    requires_credentials: bool
    credential_present: bool | None


@dataclass(frozen=True)
class ProfilePorts:
    """Профиль запуска и порты хоста, которые он собирается занять (T-3.14.19)."""

    profile: str
    sandbox: str
    ports: tuple[int, ...]


@dataclass(frozen=True)
class SandboxCertificatesState:
    """Работающая песочница: сертификаты её образов и файлы хранилища доверия."""

    sandbox: str
    required: tuple[str, ...]
    installed: tuple[str, ...]


@dataclass(frozen=True)
class HealthDeps:
    """Источники данных провайдеров; собирает корень композиции.

    Необязательные порты (``builder``, ``approvals``, ``registry_probe``,
    ``hypervisor``, ``sandboxes_busy``, ``profile_ports``, ``server_passwords``,
    ``sandbox_certificates``) подключаются по мере готовности слайсов; сетевые
    и дисковые функции подменяются в тестах. ``hypervisor`` — проверка
    платформы гипервизора без ``sbx`` (FR-ONB-03): ``True``/``False``/``None``.
    ``sandboxes_busy`` сообщает, что активна операция, создающая песочницы
    приложения: тогда их имена не считаются остатками. ``port_checker`` —
    проверка занятости порта хоста (по умолчанию ``sandboxes.ports.port_in_use``):
    ``True`` — порт занят.
    """

    library: LibraryService
    data_dir: Path
    client: SbxApi | None = None
    client_path: str | None = None
    capabilities: Capabilities | None = None
    hypervisor: Callable[[], bool | None] | None = None
    builder: BuilderStatusProvider | None = None
    approvals: Callable[[], list[object]] | None = None
    certificates_dir: Callable[[], Path | None] | None = None
    registry_probe: Callable[[], Awaitable[RegistryOutcome]] | None = None
    disk_usage: Callable[[Path], tuple[int, int, int]] | None = None
    which: Callable[[str], str | None] = shutil.which
    clock: Callable[[], datetime] = utcnow
    demo: bool = False
    sandboxes_busy: Callable[[], bool] | None = None
    stores: Callable[[], list[StoreHealth]] | None = None
    # Настройки приложения: запись о применённом профиле компании и значения
    # приложения для сверки (T-3.14.18); без них — профиль не применялся.
    settings: SettingsStore | None = None
    profile_ports: Callable[[], list[ProfilePorts]] | None = None
    server_passwords: ServerPasswordProvider | None = None
    sandbox_certificates: Callable[[], list[SandboxCertificatesState]] | None = None
    port_checker: Callable[[int], bool] | None = None


type CheckProvider = Callable[[_Compute], HealthCheck | Awaitable[HealthCheck]]


class _Compute:
    """Общие данные одного вычисления отчёта: лениво, по одному разу.

    Чтения CLI (версия, diagnose, настройки, список песочниц) и проверка
    библиотеки стоят дорого, а зависимых строк несколько — источник считается
    один раз и переживает сбой как ``None``. Проба реестра — асинхронная и
    общая для строк ``registry`` и ``proxy``.
    """

    def __init__(self, deps: HealthDeps, *, network: bool) -> None:
        self.deps = deps
        self.network = network
        self._memo: dict[str, object] = {}
        self._registry_lock: asyncio.Lock | None = None

    def _once(self, key: str, make: Callable[[], object]) -> object:
        if key in self._memo:
            return self._memo[key]
        try:
            value = make()
        except Exception as error:
            _logger.warning("health source %s failed: %s", key, type(error).__name__)
            value = None
        self._memo[key] = value
        return value

    def version(self) -> VersionInfo | None:
        if self.deps.client is None:
            return None
        return cast(VersionInfo | None, self._once("version", self.deps.client.version))

    def capabilities(self) -> CapabilitySnapshot | None:
        if self.deps.capabilities is None:
            return None
        return cast(
            CapabilitySnapshot | None,
            self._once("capabilities", self.deps.capabilities.discover),
        )

    def diagnose(self) -> DiagnoseReport | None:
        if self.deps.client is None:
            return None
        return cast(DiagnoseReport | None, self._once("diagnose", self.deps.client.diagnose))

    def hypervisor(self) -> bool | None:
        """Проверка гипервизора без ``sbx``; источника нет — ``None``."""
        source = self.deps.hypervisor
        if source is None:
            return None
        return cast(bool | None, self._once("hypervisor", source))

    def settings(self) -> dict[str, SettingEntry]:
        if self.deps.client is None:
            return {}

        def read() -> dict[str, SettingEntry]:
            assert self.deps.client is not None
            entries = self.deps.client.settings_list()
            return {entry.key: entry for entry in entries}

        return cast(dict[str, SettingEntry], self._once("settings", read))

    def daemon_status(self) -> DaemonStatus | None:
        if self.deps.client is None:
            return None
        return cast(
            DaemonStatus | None, self._once("daemon_status", self.deps.client.daemon_status)
        )

    def log_levels(self) -> dict[str, str] | None:
        """Уровни журнала демона (T-3.6.4); сбой чтения — ``None`` (строка не рушит отчёт)."""
        if self.deps.client is None:
            return None
        return cast(
            "dict[str, str] | None",
            self._once("log_levels", self.deps.client.daemon_log_level),
        )

    def sandboxes(self) -> list[SandboxSummary] | None:
        if self.deps.client is None:
            return None

        def read() -> list[SandboxSummary]:
            assert self.deps.client is not None
            return self.deps.client.list_sandboxes()

        return cast("list[SandboxSummary] | None", self._once("sandboxes", read))

    def validation(self) -> ValidationResult | None:
        """Проверка текущей библиотеки; библиотеки нет — ``None``."""

        def read() -> ValidationResult:
            return self.deps.library.current().validate()

        return cast(ValidationResult | None, self._once("validation", read))

    async def registry(self) -> RegistryOutcome | None:
        """Проба реестра: только при явном обновлении (``network=True``)."""
        if "registry" in self._memo:
            return cast(RegistryOutcome | None, self._memo["registry"])
        if self._registry_lock is None:
            self._registry_lock = asyncio.Lock()
        async with self._registry_lock:
            if "registry" in self._memo:
                return cast(RegistryOutcome | None, self._memo["registry"])
            value: RegistryOutcome | None = None
            if self.network and self.deps.registry_probe is not None:
                try:
                    value = await self.deps.registry_probe()
                except Exception as error:
                    # Сама проба упала (DNS, стек): для строк отчёта это «сеть».
                    _logger.warning("registry probe failed: %s: %s", type(error).__name__, error)
                    value = RegistryOutcome(status="network")
            self._memo["registry"] = value
            return value


# --- сборка аргументов провайдеров: помощь для повторяющихся случаев --------


def _check(
    status: CheckStatus,
    detail: Localized,
    *,
    problem: Localized | None = None,
    action: HealthAction | None = None,
    diagnose_id: str | None = None,
) -> HealthCheck:
    """Строка проверки; идентификатор проставит служба по имени провайдера."""
    return HealthCheck(
        id="",
        status=status,
        detail=detail,
        problem=problem,
        action=action,
        diagnose_id=diagnose_id,
    )


def _no_sbx() -> HealthCheck:
    return _check(status="unknown", detail=Localized(code="health.check.no_sbx"))


def _failed(reason: str) -> HealthCheck:
    return _check(
        status="unknown",
        detail=Localized(code="health.check.failed", params={"reason": reason}),
    )


def _source_failed(ctx: _Compute) -> HealthCheck:
    """Источник недоступен: без клиента — «нет sbx», иначе — сбой источника."""
    if ctx.deps.client is None:
        return _no_sbx()
    return _failed("unavailable")


def _diagnose_check(ctx: _Compute, check_id: str) -> DiagnoseCheck | None:
    """Проверка отчёта ``diagnose`` по идентификатору; отчёта нет — ``None``."""
    report = ctx.diagnose()
    if report is None:
        return None
    for check in report.checks:
        if check.id == check_id:
            return check
    return None


def _action(code: str, **params: JsonValue) -> HealthAction:
    return HealthAction(code=code, params=params)


def _find_sbx_path(deps: HealthDeps) -> str | None:
    """Путь к исполняемому файлу клиента: префикс адаптера плюс ``shutil.which``.

    Голое имя в префиксе адаптера разрешает ``which`` — в отчёт идёт найденный
    полный путь; префикс-путь проверяется на существование как есть.
    """
    candidate = deps.client_path
    if candidate is None:
        return deps.which("sbx")
    if "/" in candidate or "\\" in candidate:
        return candidate if Path(candidate).is_file() else None
    return deps.which(candidate)


# --- провайдеры проверок (порядок — таблица 6.6) -----------------------------


def check_sbx_path(ctx: _Compute) -> HealthCheck:
    path = _find_sbx_path(ctx.deps)
    if path is not None:
        return _check(
            status="ok",
            detail=Localized(code="health.detail.sbx_path", params={"path": path}),
        )
    return _check(
        status="fail",
        detail=Localized(code="health.detail.sbx_path_missing"),
        problem=Localized(code="health.problem.sbx_path_missing"),
        action=_action("health.action.open_onboarding"),
    )


def check_sbx_version(ctx: _Compute) -> HealthCheck:
    snapshot = ctx.capabilities()
    if snapshot is None:
        return _no_sbx() if ctx.deps.client is None else _failed("unavailable")
    version = snapshot.client_version
    if is_verified(version):
        return _check(
            status="ok",
            detail=Localized(code="health.detail.sbx_version", params={"version": version}),
        )
    parsed = parse_version(version)
    if parsed is not None and parsed > VERIFIED_MAX:
        # Версия новее проверенной: обновлять нечего, только предупреждение о расхождениях.
        return _check(
            status="warn",
            detail=Localized(code="health.detail.sbx_version", params={"version": version}),
            problem=Localized(
                code="health.problem.sbx_version_newer",
                params={"version": version, "range": VERIFIED_RANGE, "kind": "newer"},
            ),
            action=None,
        )
    # Версия ниже проверенной (или не разобрана): предлагается обновление sbx.
    return _check(
        status="warn",
        detail=Localized(code="health.detail.sbx_version", params={"version": version}),
        problem=Localized(
            code="health.problem.sbx_version",
            params={"version": version, "range": VERIFIED_RANGE},
        ),
        action=_action("health.action.update_sbx"),
    )


def check_daemon(ctx: _Compute) -> HealthCheck:
    version = ctx.version()
    if version is None:
        return _source_failed(ctx)
    diagnose_check = _diagnose_check(ctx, "daemon")
    daemon_healthy = version.server.state == "running" and (
        diagnose_check is None or diagnose_check.status == "pass"
    )
    if not daemon_healthy:
        return _check(
            status="fail",
            detail=Localized(code="health.detail.daemon_down"),
            problem=Localized(
                code="health.problem.daemon_down", params={"state": version.server.state}
            ),
            action=_action("health.action.start_daemon"),
            diagnose_id="daemon",
        )
    status = ctx.daemon_status()
    uptime = status.uptime if status is not None else None
    detail_code = "health.detail.daemon_up_uptime" if uptime else "health.detail.daemon_up"
    params: Params = {"uptime": uptime} if uptime else {}
    return _check(
        status="ok",
        detail=Localized(code=detail_code, params=params),
        diagnose_id="daemon",
    )


def check_auth(ctx: _Compute) -> HealthCheck:
    check = _diagnose_check(ctx, "authentication")
    if check is None:
        return _source_failed(ctx)
    if check.status == "pass":
        return _check(
            status="ok", detail=Localized(code="health.detail.auth_ok"), diagnose_id=check.id
        )
    return _check(
        status="fail",
        detail=Localized(code="health.detail.auth_required"),
        problem=Localized(code="health.problem.auth_required"),
        action=_action("health.action.login"),
        diagnose_id=check.id,
    )


def check_virtualization(ctx: _Compute) -> HealthCheck:
    check = _diagnose_check(ctx, "virtualization")
    if check is not None:
        if check.status == "pass":
            return _check(
                status="ok",
                detail=Localized(code="health.detail.virtualization_ok"),
                diagnose_id=check.id,
            )
        return _check(
            status="fail",
            detail=Localized(code="health.detail.virtualization_bad"),
            problem=Localized(code="health.problem.virtualization"),
            action=_action("health.action.enable_virtualization"),
            diagnose_id=check.id,
        )
    # Отчёта diagnose нет (нет sbx или он недоступен): отвечаем по собственной
    # проверке платформы гипервизора — та же способность, что у sbx diagnose.
    value = ctx.hypervisor()
    if value is True:
        return _check(status="ok", detail=Localized(code="health.detail.virtualization_ok"))
    if value is False:
        return _check(
            status="fail",
            detail=Localized(code="health.detail.virtualization_bad"),
            problem=Localized(code="health.problem.virtualization"),
            action=_action("health.action.enable_virtualization"),
        )
    if ctx.deps.hypervisor is None:
        return _source_failed(ctx)
    return _check(status="unknown", detail=Localized(code="health.check.unknown"))


def _policy_is_deny_all(check: DiagnoseCheck) -> bool:
    """Политика deny-all: статус проверки и разобранный режим, подстрока — запасной путь."""
    if check.status != "pass":
        return False
    mode = policy_mode_from_message(check.message)
    if mode in POLICY_MODES:
        return mode == "deny-all"
    # Формат сообщения без разобранного режима: подстрока как запасной путь.
    return "deny-all" in check.message


def check_policy(ctx: _Compute) -> HealthCheck:
    check = _diagnose_check(ctx, "global-network-policy")
    if check is None:
        return _source_failed(ctx)
    if _policy_is_deny_all(check):
        return _check(
            status="ok", detail=Localized(code="health.detail.policy_ok"), diagnose_id=check.id
        )
    return _check(
        status="fail",
        detail=Localized(code="health.detail.policy_not_deny_all"),
        problem=Localized(code="health.problem.policy"),
        action=_action("health.action.set_policy"),
        diagnose_id=check.id,
    )


def check_telemetry(ctx: _Compute) -> HealthCheck:
    entry = ctx.settings().get("telemetry.disabled")
    if entry is None:
        return _source_failed(ctx)
    if entry.value is True:
        return _check(status="ok", detail=Localized(code="health.detail.telemetry_off"))
    return _check(
        status="warn",
        detail=Localized(code="health.detail.telemetry_on"),
        problem=Localized(code="health.problem.telemetry_on"),
        action=_action("health.action.disable_telemetry"),
    )


def check_ssh(ctx: _Compute) -> HealthCheck:
    check = _diagnose_check(ctx, "ssh-client-config")
    if check is None:
        return _source_failed(ctx)
    if check.status == "pass":
        return _check(
            status="ok", detail=Localized(code="health.detail.ssh_ok"), diagnose_id=check.id
        )
    # Шаг необязательный: не пройден — предупреждение, не сбой (таблица 6.6).
    return _check(
        status="warn",
        detail=Localized(code="health.detail.ssh_bad"),
        problem=Localized(code="health.problem.ssh"),
        action=_action("health.action.setup_ssh"),
        diagnose_id=check.id,
    )


def check_builder(ctx: _Compute) -> HealthCheck:
    provider = ctx.deps.builder
    if provider is None:
        return _check(status="unknown", detail=Localized(code="health.detail.builder_unknown"))
    status = provider.builder_status()
    if status is None:
        return _check(status="unknown", detail=Localized(code="health.detail.builder_unknown"))
    if not status.exists:
        return _check(
            status="fail",
            detail=Localized(code="health.detail.builder_missing"),
            problem=Localized(code="health.problem.builder_missing"),
            action=_action("health.action.bootstrap_builder"),
        )
    if status.error is not None:
        return _check(
            status="fail",
            detail=Localized(code="health.detail.builder_error"),
            problem=status.error,
            action=_action("health.action.bootstrap_builder"),
        )
    if not status.running:
        return _check(
            status="warn",
            detail=Localized(code="health.detail.builder_stopped"),
            problem=Localized(code="health.problem.builder_stopped"),
            action=_action("health.action.bootstrap_builder"),
        )
    return _check(
        status="ok",
        detail=Localized(code="health.detail.builder_ok", params={"name": status.name}),
    )


async def check_registry(ctx: _Compute) -> HealthCheck:
    outcome = await ctx.registry()
    if outcome is None:
        return _check(
            status="unknown",
            detail=Localized(code="health.detail.registry_not_probed"),
            action=_action("health.action.recheck"),
        )
    if outcome.status == "ok":
        return _check(
            status="ok",
            detail=Localized(
                code="health.detail.registry_ok",
                params={"status": outcome.http_status if outcome.http_status else 0},
            ),
        )
    if outcome.status == "proxy":
        problem = Localized(code="health.problem.registry_proxy")
    elif outcome.status == "network":
        problem = Localized(code="health.problem.registry_network")
    else:
        problem = Localized(
            code="health.problem.registry_unexpected",
            params={"status": outcome.http_status if outcome.http_status else 0},
        )
    return _check(
        status="fail",
        detail=Localized(code="health.detail.registry_bad"),
        problem=problem,
        action=_action("health.action.open_sbx_settings"),
    )


async def check_proxy(ctx: _Compute) -> HealthCheck:
    outcome = await ctx.registry()
    if outcome is None:
        return _check(status="unknown", detail=Localized(code="health.detail.proxy_not_checked"))
    proxy = ctx.settings().get("proxy")
    no_proxy = ctx.settings().get("no_proxy")
    configured = bool(proxy and isinstance(proxy.value, str) and proxy.value) or bool(
        no_proxy and isinstance(no_proxy.value, str) and no_proxy.value
    )
    if outcome.status == "ok" or configured:
        detail_code = "health.detail.proxy_set" if configured else "health.detail.proxy_direct"
        return _check(status="ok", detail=Localized(code=detail_code))
    # Сеть не прошла, а прокси не задан: возможно, сеть требует прокси.
    return _check(
        status="warn",
        detail=Localized(code="health.detail.proxy_unset"),
        problem=Localized(code="health.problem.proxy_required"),
        action=_action("health.action.open_sbx_settings"),
    )


def check_library(ctx: _Compute) -> HealthCheck:
    validation = ctx.validation()
    if validation is None:
        return _check(
            status="fail",
            detail=Localized(code="health.detail.no_library"),
            problem=Localized(code="health.problem.no_library"),
            action=_action("health.action.open_library"),
        )
    try:
        name = ctx.deps.library.current().name
    except CodeError:
        name = ""
    if validation.ok:
        return _check(
            status="ok",
            detail=Localized(code="health.detail.library_ok", params={"name": name}),
        )
    return _check(
        status="fail",
        detail=Localized(code="health.detail.library_issues"),
        problem=Localized(
            code="health.problem.library", params={"count": _error_count(validation)}
        ),
        action=_action("health.action.open_library"),
    )


def check_images(ctx: _Compute) -> HealthCheck:
    validation = ctx.validation()
    if validation is None:
        return _check(
            status="fail",
            detail=Localized(code="health.detail.no_library"),
            problem=Localized(code="health.problem.no_library"),
            action=_action("health.action.open_library"),
        )
    broken = sorted(
        {
            Path(issue.file).stem
            for issue in validation.issues
            if issue.file and issue.file.startswith("images/")
        }
    )
    if not broken:
        try:
            count = len(ctx.deps.library.current().list_documents("image"))
        except CodeError:
            count = 0
        return _check(
            status="ok",
            detail=Localized(code="health.detail.images_ok", params={"count": count}),
        )
    return _check(
        status="fail",
        detail=Localized(code="health.detail.images_broken", params={"images": ", ".join(broken)}),
        problem=Localized(code="health.problem.images", params={"images": ", ".join(broken)}),
        action=_action("health.action.open_image", image=broken[0]),
    )


def check_disk(ctx: _Compute) -> HealthCheck:
    usage = ctx.deps.disk_usage or shutil.disk_usage
    _total, _used, free = usage(ctx.deps.data_dir)
    if free >= DISK_BUILD_MIN_BYTES:
        return _check(
            status="ok",
            detail=Localized(code="health.detail.disk_ok", params={"free": free}),
        )
    return _check(
        status="fail",
        detail=Localized(code="health.detail.disk_low", params={"free": free}),
        problem=Localized(code="health.problem.disk", params={"free": free}),
        action=_action("health.action.free_space"),
    )


def check_build_sandboxes(ctx: _Compute) -> HealthCheck:
    sandboxes = ctx.sandboxes()
    if sandboxes is None:
        return _source_failed(ctx)
    busy = ctx.deps.sandboxes_busy is not None and ctx.deps.sandboxes_busy()
    leftovers = [
        sandbox.name
        for sandbox in sandboxes
        if (sandbox.name.startswith(BUILD_SANDBOX_PREFIX) and sandbox.name != BUILDER_SANDBOX_NAME)
        or (
            not busy
            and (
                sandbox.name.startswith(SANDBOX_PREFIX)
                or sandbox.name.startswith(CHECK_SANDBOX_PREFIX)
            )
        )
    ]
    if not leftovers:
        return _check(status="ok", detail=Localized(code="health.detail.build_sandboxes_ok"))
    return _check(
        status="warn",
        detail=Localized(code="health.detail.build_sandboxes_left"),
        problem=Localized(
            code="health.problem.build_sandboxes", params={"names": ", ".join(leftovers)}
        ),
        action=_action("health.action.open_sandboxes"),
    )


def check_profile_ports(ctx: _Compute) -> HealthCheck:
    """Порты хоста, которые профили собираются занять, свободны (T-3.14.19).

    Норма — порты ``server.port`` и ``sandbox.ports[].host`` свободны или их
    держит работающая песочница этого же профиля: такие профили не проверяются.
    Занятый порт у остальных — предупреждение с перечнем «профиль (порт)».
    """
    source = ctx.deps.profile_ports
    if source is None:
        return _check(
            status="skipped", detail=Localized(code="health.detail.profile_ports_skipped")
        )
    try:
        plans = source()
    except CodeError:
        return _source_failed(ctx)
    if not plans:
        return _check(status="ok", detail=Localized(code="health.detail.profile_ports_none"))
    if ctx.deps.client is None:
        return _no_sbx()
    sandboxes = ctx.sandboxes()
    if sandboxes is None:
        return _source_failed(ctx)
    running = {summary.name for summary in sandboxes if summary.status == "running"}
    checker = ctx.deps.port_checker or port_in_use
    busy: list[tuple[str, int]] = []
    checked = 0
    for plan in plans:
        # Своя работающая песочница уже держит свои порты — это норма.
        if plan.sandbox in running:
            continue
        checked += 1
        busy.extend((plan.profile, port) for port in plan.ports if checker(port))
    if busy:
        params: Params = {
            "profile": busy[0][0],
            "port": busy[0][1],
            "profiles": ", ".join(f"{profile} ({port})" for profile, port in busy),
            "count": len(busy),
        }
        return _check(
            status="warn",
            detail=Localized(code="health.detail.profile_ports_busy", params=params),
            problem=Localized(code="health.problem.profile_ports", params=params),
        )
    if checked == 0:
        return _check(
            status="ok",
            detail=Localized(
                code="health.detail.profile_ports_running", params={"count": len(plans)}
            ),
        )
    return _check(
        status="ok",
        detail=Localized(code="health.detail.profile_ports_free", params={"count": checked}),
    )


def check_server_password(ctx: _Compute) -> HealthCheck:
    """Пароль сервера агента задан приложением для работающих песочниц (T-3.14.19).

    Норма — у каждой работающей песочницы с сервером агента (агент
    ``opencode`` в ``sbx ls``) пароль сервера сохранён приложением в месте из
    настройки ``serverPasswordStore``; внешний пароль не считается.
    """
    provider = ctx.deps.server_passwords
    if provider is None:
        return _check(
            status="skipped", detail=Localized(code="health.detail.server_password_skipped")
        )
    if ctx.deps.client is None:
        return _no_sbx()
    sandboxes = ctx.sandboxes()
    if sandboxes is None:
        return _source_failed(ctx)
    targets = [
        summary
        for summary in sandboxes
        if summary.status == "running" and summary.agent == "opencode"
    ]
    if not targets:
        return _check(status="ok", detail=Localized(code="health.detail.server_password_none"))
    missing: list[str] = []
    unknown: list[str] = []
    for summary in targets:
        try:
            stored = provider.stored(summary.name)
        except CodeError:
            return _source_failed(ctx)
        if stored is True:
            continue
        if stored is None:
            unknown.append(summary.name)
        else:
            missing.append(summary.name)
    if missing:
        params: Params = {"sandboxes": ", ".join(missing), "count": len(missing)}
        action = _action("health.action.set_server_password")
        if len(missing) == 1:
            profile_id = provider.profile_for(missing[0])
            if profile_id is not None:
                action = _action("health.action.set_server_password", profile=profile_id)
        return _check(
            status="warn",
            detail=Localized(code="health.detail.server_password_missing", params=params),
            problem=Localized(code="health.problem.server_password", params=params),
            action=action,
        )
    if unknown:
        return _check(
            status="unknown",
            detail=Localized(
                code="health.detail.server_password_unknown",
                params={"sandboxes": ", ".join(unknown), "count": len(unknown)},
            ),
        )
    return _check(
        status="ok",
        detail=Localized(code="health.detail.server_password_ok", params={"count": len(targets)}),
    )


def check_approvals(ctx: _Compute) -> HealthCheck:
    source = ctx.deps.approvals
    pending = len(source()) if source is not None else 0
    if pending:
        return _check(
            status="warn",
            detail=Localized(code="health.detail.approvals_pending", params={"count": pending}),
            problem=Localized(code="health.problem.approvals", params={"count": pending}),
            action=_action("health.action.open_approvals"),
        )
    return _check(status="ok", detail=Localized(code="health.detail.approvals_none"))


def check_certificates(ctx: _Compute) -> HealthCheck:
    resolve = ctx.deps.certificates_dir
    directory = resolve() if resolve is not None else None
    if directory is None:
        return _check(status="unknown", detail=Localized(code="health.detail.no_library"))
    findings = inspect_certificates(directory, now=ctx.deps.clock())
    if not findings:
        return _check(status="ok", detail=Localized(code="health.detail.certificates_none"))
    status = worst_status(findings)
    if status == "fail":
        files = ", ".join(names_by_status(findings, "fail"))
        return _check(
            status="fail",
            detail=Localized(code="health.detail.certificates_bad", params={"files": files}),
            problem=Localized(code="health.problem.certificates_bad", params={"files": files}),
            action=_action("health.action.open_certificates"),
        )
    if status == "warn":
        files = ", ".join(names_by_status(findings, "warn"))
        return _check(
            status="warn",
            detail=Localized(code="health.detail.certificates_expiring", params={"files": files}),
            problem=Localized(code="health.problem.certificates_expiring", params={"files": files}),
            action=_action("health.action.open_certificates"),
        )
    return _check(
        status="ok",
        detail=Localized(code="health.detail.certificates_ok", params={"count": len(findings)}),
    )


def check_sandbox_certificates(ctx: _Compute) -> HealthCheck:
    """Сертификаты образов работающих песочниц установлены в песочницах (T-3.14.19).

    Норма — все сертификаты ``image.certificates`` образов, из которых собраны
    работающие песочницы, есть в хранилище доверия этих песочниц (файл
    ``<имя>.crt`` образа или ``sbx-studio-<имя>.crt`` ручной установки).
    """
    if ctx.validation() is None:
        return _check(status="unknown", detail=Localized(code="health.detail.no_library"))
    source = ctx.deps.sandbox_certificates
    if source is None:
        return _check(
            status="skipped", detail=Localized(code="health.detail.sandbox_certificates_skipped")
        )
    if ctx.deps.client is None:
        return _no_sbx()
    try:
        states = source()
    except CodeError:
        return _source_failed(ctx)
    if states is None:
        return _source_failed(ctx)
    gaps = [
        (state.sandbox, [name for name in state.required if name not in state.installed])
        for state in states
    ]
    gaps = [(sandbox, names) for sandbox, names in gaps if names]
    if not gaps:
        if not states:
            return _check(
                status="ok", detail=Localized(code="health.detail.sandbox_certificates_none")
            )
        return _check(
            status="ok",
            detail=Localized(
                code="health.detail.sandbox_certificates_ok", params={"count": len(states)}
            ),
        )
    params: Params = {
        "sandboxes": "; ".join(f"{sandbox}: {', '.join(names)}" for sandbox, names in gaps),
        "count": len(gaps),
    }
    action = _action("health.action.open_certificates")
    if len(gaps) == 1:
        action = _action("health.action.open_certificates", sandbox=gaps[0][0])
    return _check(
        status="warn",
        detail=Localized(code="health.detail.sandbox_certificates_missing", params=params),
        problem=Localized(code="health.problem.sandbox_certificates", params=params),
        action=action,
    )


def check_company_profile(ctx: _Compute) -> HealthCheck:
    """Сверка настроек `sbx` и приложения с применённым профилем компании (T-3.14.18).

    Записи о применении нет — норма («профиль компании не применялся»).
    Запись есть — текущие значения `sbx` читаются тем же списком настроек,
    что у строк `telemetry`/`proxy`, режим политики — из отчёта `sbx diagnose`;
    настройки приложения (`proxyBypass`, `defaultResources`) — из `settings.json`;
    сертификаты и провайдеры — по файлам библиотеки. Расхождение —
    предупреждение с действием «Применить заново» (параметр `storeId` —
    хранилище, из которого применён профиль).
    """
    store = ctx.deps.settings
    if store is None:
        return _check(status="ok", detail=Localized(code="health.detail.company_profile_none"))
    current = store.data
    applied = current.company_profile
    if applied is None:
        return _check(status="ok", detail=Localized(code="health.detail.company_profile_none"))

    entries: dict[str, object] = {}
    policy_mode: str | None = None
    if applied_has_sbx(applied):
        if ctx.deps.client is None:
            return _no_sbx()
        raw = ctx.settings()
        if not isinstance(raw, dict):
            return _failed("unavailable")
        entries = cast(dict[str, object], raw)
        report = ctx.diagnose()
        if applied.sbx.policy_mode is not None and report is None:
            return _failed("unavailable")
        policy_mode = policy_mode_from_report(report)

    def certificate_present(name: str) -> bool:
        try:
            return ctx.deps.library.current().certificate_path(name).is_file()
        except CodeError:
            return False

    def provider_present(provider_id: str) -> bool:
        try:
            ctx.deps.library.current().read_document("provider", provider_id, check_changes=False)
        except CodeError as error:
            return error.body.code != "file.not_found"
        except OSError:
            return False
        return True

    fields = divergence_fields(
        applied,
        current,
        entries,
        policy_mode,
        certificate_present=certificate_present,
        provider_present=provider_present,
    )
    if not fields:
        return _check(
            status="ok",
            detail=Localized(
                code="health.detail.company_profile_ok",
                params={"title": applied.title, "version": applied.version},
            ),
        )
    params: Params = {"title": applied.title, "version": applied.version}
    params["fields"] = ", ".join(fields)
    return _check(
        status="warn",
        detail=Localized(
            code="health.detail.company_profile_diverged",
            params={"title": applied.title, "version": applied.version},
        ),
        problem=Localized(code="health.problem.company_profile", params=params),
        action=_action("health.action.apply_company_profile", storeId=applied.store_id),
    )


def check_stores(ctx: _Compute) -> HealthCheck:
    source = ctx.deps.stores
    if source is None:
        return _check(status="skipped", detail=Localized(code="health.detail.stores_skipped"))
    try:
        stores = source()
    except CodeError:
        return _check(status="unknown", detail=Localized(code="health.detail.stores_failed"))
    if not stores:
        return _check(status="ok", detail=Localized(code="health.detail.stores_none"))
    missing = [
        item.title or item.id
        for item in stores
        if item.requires_credentials and item.credential_present is False
    ]
    if missing:
        names = ", ".join(missing)
        return _check(
            status="fail",
            detail=Localized(
                code="health.detail.stores_credentials_missing", params={"stores": names}
            ),
            problem=Localized(code="health.problem.stores_credentials", params={"stores": names}),
            action=_action("health.action.open_stores"),
        )
    unknown = any(item.requires_credentials and item.credential_present is None for item in stores)
    if unknown:
        return _check(
            status="unknown",
            detail=Localized(
                code="health.detail.stores_credentials_unknown", params={"count": len(stores)}
            ),
            action=_action("health.action.open_stores"),
        )
    return _check(
        status="ok",
        detail=Localized(code="health.detail.stores_ok", params={"count": len(stores)}),
    )


def check_log_level(ctx: _Compute) -> HealthCheck:
    """Уровни журнала демона (T-3.6.4): ``debug`` — предупреждение, иначе норма.

    В демо-режиме строка пропускается (менять уровень на записях бессмысленно);
    без чтения — ``unknown`` с тем же пояснением.
    """
    if ctx.deps.demo:
        return _check(status="skipped", detail=Localized(code=HEALTH_SKIPPED_CODE))
    levels = ctx.log_levels()
    if levels is None:
        if ctx.deps.client is None:
            return _no_sbx()
        return _check(
            status="unknown",
            detail=Localized(code=HEALTH_SKIPPED_CODE),
            action=_action("health.action.open_sbx_settings"),
        )
    detail = Localized(
        code=HEALTH_DETAIL_CODE,
        params={
            GENERAL_CATEGORY: levels.get(GENERAL_CATEGORY, "unknown"),
            PROXY_CATEGORY: levels.get(PROXY_CATEGORY, "unknown"),
        },
    )
    if "debug" in (levels.get(GENERAL_CATEGORY), levels.get(PROXY_CATEGORY)):
        return _check(status="warn", detail=detail, problem=Localized(code=HEALTH_PROBLEM_CODE))
    return _check(status="ok", detail=detail)


def build_providers() -> list[tuple[str, CheckProvider]]:
    """Проверки в порядке таблицы 6.6; идентификаторы — стабильный контракт."""
    return [
        ("sbx-path", check_sbx_path),
        ("sbx-version", check_sbx_version),
        ("daemon", check_daemon),
        ("auth", check_auth),
        ("virtualization", check_virtualization),
        ("policy", check_policy),
        ("telemetry", check_telemetry),
        ("ssh", check_ssh),
        ("builder", check_builder),
        ("registry", check_registry),
        ("proxy", check_proxy),
        ("library", check_library),
        ("images", check_images),
        ("disk", check_disk),
        ("build-sandboxes", check_build_sandboxes),
        ("profile-ports", check_profile_ports),
        ("server-password", check_server_password),
        ("approvals", check_approvals),
        ("certificates", check_certificates),
        ("sandbox-certificates", check_sandbox_certificates),
        ("stores", check_stores),
        # Уровень журнала демона (T-3.6.4) — в конце, чтобы правки таблицы 6.6
        # не двигали прежние строки.
        ("log_level", check_log_level),
        # Сверка с применённым профилем компании (T-3.14.18) — в конце, как log_level.
        ("company-profile", check_company_profile),
    ]


def _error_count(validation: ValidationResult) -> int:
    """Число ошибок проверки: предупреждения ошибкой не считаются (FR-LIB-05)."""
    return sum(1 for issue in validation.issues if issue.code not in WARNING_CODES)


# --- служба -------------------------------------------------------------------


class HealthService:
    """Состояние окружения: кеш на 5 минут, single-flight, отчёт ``diagnose``."""

    def __init__(
        self,
        deps: HealthDeps,
        *,
        providers: list[tuple[str, CheckProvider]] | None = None,
        ttl_sec: float = HEALTH_TTL_SEC,
        clock: Callable[[], float] = time.monotonic,
        tail_counter: Callable[[int], int] | None = None,
        scrubber: SecretScrubber | None = None,
    ) -> None:
        self._deps = deps
        self._providers = providers if providers is not None else build_providers()
        self._ttl_sec = ttl_sec
        self._clock = clock
        # Счётчик слежения за журналом: хвост оконечен им (``DaemonLogWatcher.align_tail``).
        self._tail_counter = tail_counter
        # Фильтр сокрытия строк журнала демона; ``None`` — только в тестах без секретов.
        self._scrubber = scrubber
        self._lock = asyncio.Lock()
        self._cache: tuple[float, EnvironmentHealth] | None = None
        self._diagnose_lock = threading.Lock()
        self._diagnose_cache: tuple[float, DiagnoseReportOut] | None = None
        self._last_diagnose: DiagnoseReport | None = None

    async def health(self) -> EnvironmentHealth:
        """Отчёт из кеша; кеша нет или истёк — вычисление без сетевых проб."""
        fresh = self._fresh()
        if fresh is not None:
            return fresh
        return await self._compute(network=False, force=False)

    async def refresh(self) -> EnvironmentHealth:
        """Полная проверка, включая сетевые пробы; результат идёт в кеш."""
        return await self._compute(network=True, force=True)

    async def probe_registry(self) -> RegistryOutcome | None:
        """Одна сетевая проба реестра без вычисления отчёта (FR-SET-04).

        Тот же порт ``registry_probe`` и тот же адрес, что строка ``registry``
        отчёта; транспортный сбой (DNS, стек) считается «сетью», как там.
        ``None`` — сетевые пробы в этом окружении отключены (демо, герметичный
        запуск): у проверки пути к реестру свой ответ на это.
        """
        probe = self._deps.registry_probe
        if probe is None:
            return None
        try:
            return await probe()
        except Exception as error:
            _logger.warning("registry probe failed: %s: %s", type(error).__name__, error)
            return RegistryOutcome(status="network")

    async def _compute(self, *, network: bool, force: bool) -> EnvironmentHealth:
        async with self._lock:
            if not force:
                fresh = self._fresh()
                if fresh is not None:
                    return fresh
            ctx = _Compute(self._deps, network=network)
            checks = await asyncio.gather(
                *[
                    self._run_provider(check_id, provider, ctx)
                    for check_id, provider in self._providers
                ]
            )
            report = self._assemble(ctx, checks)
            self._last_diagnose = ctx.diagnose()
            self._cache = (self._clock() + self._ttl_sec, report)
            return report

    def _fresh(self) -> EnvironmentHealth | None:
        if self._cache is None:
            return None
        deadline, report = self._cache
        if self._clock() >= deadline:
            return None
        return report.model_copy(update={"cached": True})

    async def _run_provider(
        self, check_id: str, provider: CheckProvider, ctx: _Compute
    ) -> HealthCheck:
        """Запускает провайдера с таймаутом; сбой не рушит отчёт.

        Синхронные провайдеры читают CLI и библиотеку блокирующими вызовами —
        они идут в поток, чтобы цикл событий не стоял, пока считается отчёт
        (10.3.1); асинхронные (сетевая проба) возвращают сопрограмму и
        выполняются в цикле.
        """

        async def invoke() -> HealthCheck:
            result = await asyncio.to_thread(provider, ctx)
            if inspect.isawaitable(result):
                result = await result
            return result

        try:
            check = await asyncio.wait_for(invoke(), PROVIDER_TIMEOUT_SEC)
        except TimeoutError:
            _logger.warning(
                "health check %s timed out after %.0f s", check_id, PROVIDER_TIMEOUT_SEC
            )
            check = _failed("timeout")
        except asyncio.CancelledError:
            raise
        except Exception as error:
            _logger.warning("health check %s failed: %s", check_id, type(error).__name__)
            check = _failed(type(error).__name__)
        return check.model_copy(update={"id": check_id})

    def _assemble(self, ctx: _Compute, checks: list[HealthCheck]) -> EnvironmentHealth:
        summary = HealthSummary(
            ok=sum(1 for check in checks if check.status == "ok"),
            warn=sum(1 for check in checks if check.status == "warn"),
            fail=sum(1 for check in checks if check.status == "fail"),
            unknown=sum(1 for check in checks if check.status == "unknown"),
            skipped=sum(1 for check in checks if check.status == "skipped"),
        )
        return EnvironmentHealth(
            checked_at=ctx.deps.clock(),
            cached=False,
            sbx=self._sbx_health(ctx),
            checks=checks,
            summary=summary,
        )

    def _sbx_health(self, ctx: _Compute) -> SbxHealth | None:
        version = ctx.version()
        path = _find_sbx_path(ctx.deps)
        found = version is not None or path is not None
        if not found:
            return None
        client_version = version.client.version if version is not None else None
        return SbxHealth(
            found=True,
            path=path,
            client_version=client_version or None,
            daemon_state=version.server.state if version is not None else None,
            daemon_version=version.server.version or None if version is not None else None,
            verified=is_verified(client_version) if client_version else False,
            verified_range=VERIFIED_RANGE if client_version else None,
        )

    def latest_diagnose(self) -> DiagnoseReport | None:
        """Сырой отчёт образа последнего вычисления (для живых фактов мастера)."""
        return self._last_diagnose

    def invalidate(self) -> None:
        """Сбрасывает кеш отчёта и diagnose: после смены политики или настроек."""
        self._cache = None
        with self._diagnose_lock:
            self._diagnose_cache = None
        self._last_diagnose = None

    # --- отчёт sbx diagnose и хвост журнала ---------------------------------

    def diagnose(self) -> DiagnoseReportOut:
        """Отчёт ``sbx diagnose --json`` без потерь; кеш на 5 минут (FR-DIA-02)."""
        with self._diagnose_lock:
            if self._diagnose_cache is not None:
                deadline, cached = self._diagnose_cache
                if self._clock() < deadline:
                    return cached
            if self._deps.client is None:
                raise CodeError(
                    ErrorBody(
                        code="diagnose.unavailable",
                        technical="diagnose requires the sbx client",
                    )
                )
            fresh = self._deps.client.diagnose()
            out = DiagnoseReportOut(
                checks=[
                    DiagnoseCheckOut(
                        id=check.id,
                        name=check.name,
                        status=check.status,
                        message=check.message,
                        detail=check.detail,
                        hint=check.hint,
                    )
                    for check in fresh.checks
                ],
                # Ключ CLI — «pass»: строится по алиасу, как в разборе адаптера.
                summary=DiagnoseSummaryOut.model_validate(
                    {
                        "pass": fresh.summary.passed,
                        "warn": fresh.summary.warn,
                        "fail": fresh.summary.fail,
                        "skip": fresh.summary.skip,
                    }
                ),
                checked_at=self._deps.clock(),
            )
            self._diagnose_cache = (self._clock() + self._ttl_sec, out)
            return out

    def daemon_log_tail(self, max_lines: int | None) -> DaemonLogTail:
        """Хвост журнала демона; без клиента sbx — ошибка с кодом.

        Хвост оконечен счётчиком слежения, когда тот подключён: строки событий
        ``daemon.log`` получают номера больше последней строки хвоста.
        """
        if self._deps.client is None:
            raise daemon_tail_unavailable("daemon log tail requires the sbx client")
        limit = clamp_tail_lines(max_lines)
        lines = read_daemon_log_tail(self._deps.client, limit, self._scrubber)
        first_line = self._tail_counter(len(lines)) if self._tail_counter else 1
        return numbered_tail(lines, first_line, limit)


__all__ = [
    "DISK_BUILD_MIN_BYTES",
    "HEALTH_TTL_SEC",
    "REGISTRY_URL",
    "DiagnoseCheckOut",
    "DiagnoseReportOut",
    "DiagnoseSummaryOut",
    "EnvironmentHealth",
    "HealthAction",
    "HealthCheck",
    "HealthDeps",
    "HealthService",
    "HealthSummary",
    "ProfilePorts",
    "RegistryOutcome",
    "SandboxCertificatesState",
    "SbxHealth",
    "build_providers",
]
