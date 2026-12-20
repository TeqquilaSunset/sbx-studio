"""Поддельный sbx в памяти (TD-11): тот же интерфейс ``SbxApi`` на записанных ответах.

Для демо-режима и быстрых тестов: отвечает из записей с настраиваемой задержкой,
сценариями сбоев (``fail-build``, ``exit-125``, ``timeout``, ``stream``) и
потоковой выдачей строк журнала. Настоящий запуск процессов проверяется
исполняемым сценарием ``tools/fake_sbx.py``. Отмена (``cancel_active``) — заглушка:
идущих процессов у подделки нет.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Sequence
from typing import Any

from sbx_studio.platform.processes import OutputCallback
from sbx_studio.sbx.client import (
    diagnose_args,
    inspect_args,
    kit_builder_status_args,
    kit_validate_args,
    list_ports_args,
    list_sandboxes_args,
    list_templates_args,
    policy_list_args,
    policy_log_args,
    version_args,
)
from sbx_studio.sbx.commands.approvals import ApprovalsFake
from sbx_studio.sbx.commands.build import BuildFake
from sbx_studio.sbx.commands.diagnostics import DiagnosticsFake
from sbx_studio.sbx.commands.maintenance_read import MaintenanceReadFake
from sbx_studio.sbx.commands.maintenance_write import MaintenanceFake
from sbx_studio.sbx.commands.mcp import McpFake
from sbx_studio.sbx.commands.mcp_oauth import McpOAuthFake
from sbx_studio.sbx.commands.policies import PoliciesFake
from sbx_studio.sbx.commands.policy_inspect import PolicyInspectFake
from sbx_studio.sbx.commands.sandboxes import SandboxesFake
from sbx_studio.sbx.commands.secrets import SecretsFake
from sbx_studio.sbx.commands.setup import SetupFake
from sbx_studio.sbx.commands.skills import SkillsFake
from sbx_studio.sbx.commands.ssh import SshFake
from sbx_studio.sbx.commands.volumes import VolumesFake
from sbx_studio.sbx.fixtures import RecordStore, SbxRecord
from sbx_studio.sbx.models import (
    DiagnoseReport,
    KitBuilderStatus,
    KitValidateResult,
    PolicyLog,
    PolicyRules,
    PortMapping,
    SandboxInfo,
    SandboxSummary,
    TemplateImage,
    VersionInfo,
)
from sbx_studio.sbx.parsers import (
    FAKE_STDERR_BUILD_FAILED,
    FAKE_STDERR_EXIT_125,
    SbxError,
    parse_diagnose,
    parse_json,
    parse_kit_builder_status,
    parse_kit_validate,
    parse_policy_log,
    parse_policy_rules,
    parse_ports,
    parse_sandbox_info,
    parse_sandboxes,
    parse_templates,
    parse_version,
)

#: Сценарии сбоев демо-режима (TD-11): поведение подменяется целиком.
SCENARIOS = ("fail-build", "exit-125", "timeout", "stream")

STREAM_MARKER_PREFIX = "stream"
STREAM_DEFAULT_LINES = 10


class FakeSbx(
    SetupFake,
    SshFake,
    DiagnosticsFake,
    MaintenanceReadFake,
    ApprovalsFake,  # --- пакет 3.2: два демо-запроса, ответ недоступен ---
    PoliciesFake,
    PolicyInspectFake,  # --- пакет 3.2: проверка, подробности правила, профили ---
    BuildFake,
    SandboxesFake,
    SecretsFake,
    SkillsFake,
    VolumesFake,
    # --- пакет 3.7: MCP-серверы; статус авторизации и его удаление объявлены
    # в обеих примесях — действует первая по MRO (McpFake, полный статус) ---
    McpFake,
    McpOAuthFake,
    MaintenanceFake,  # --- пакет 3.6: выход, обновление, сброс ---
):
    """Отвечает как CLI из записей; конструктор повторяет настройки записи.

    Команды диагностики добавлены примесью ``DiagnosticsFake`` (T-2.1.10),
    команды настройки окружения — примесью ``SetupFake`` (записей нет —
    ``sbx.demo_no_record``), команды SSH-доступа — примесью ``SshFake``
    (состояние «настроено» в памяти, файлы не меняются), команды сборки —
    примесью ``BuildFake`` (имитация сборки, проверок и шаблона), команды
    песочниц — примесью ``SandboxesFake`` (записей нет — ``sbx.demo_no_record``),
    команды ключей — примесью ``SecretsFake`` (список из записей), команды
    навыков — примесью ``SkillsFake`` (список из записи ``skills-ls.json``),
    команды MCP-серверов — примесью ``McpFake`` (три синтетические
    демо-регистрации, меняющие действия — ``sbx.demo_no_record``),
    команды томов — примесью ``VolumesFake`` (список из записи
    ``volume-ls.json``), команды проверки «что если» — примесью
    ``PolicyInspectFake`` (пакет 3.2: ответы из записей, для прочих целей —
    отказ по умолчанию), команды входящих разрешений — примесью
    ``ApprovalsFake`` (два синтетических демо-запроса, ответ недоступен).
    """

    def __init__(
        self,
        records: RecordStore,
        *,
        delay_ms: int = 0,
        scenario: str | None = None,
        stream_lines: int = 0,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        if scenario is not None and scenario not in SCENARIOS:
            raise ValueError(f"unknown scenario: {scenario}")
        self._records = records
        self._delay_ms = delay_ms
        self._scenario = scenario
        self._stream_lines = stream_lines
        self._clock = clock
        self._sleep = sleep

    # --- служебное ----------------------------------------------------------

    def _emulate_call(self, args: Sequence[str], *, raise_on_error: bool = True) -> SbxRecord:
        """Общая часть вызова: сценарии сбоев, задержка, поиск записи.

        ``raise_on_error=False`` — для команд, чей ненулевой код выхода является
        результатом (``kit validate`` возвращает вердикт, а не ошибку).
        Сценарий ``fail-build`` обрабатывается в ``kit_validate`` — как у клиента:
        неудавшаяся сборка даёт вердикт «не пройдено», а не ошибку вызова.
        """
        if self._scenario == "exit-125":
            raise SbxError(
                "sbx.command_failed",
                {"args": list(args), "exitCode": 125},
                f"fake sbx: exit 125 for {list(args)}",
                raw=FAKE_STDERR_EXIT_125,
                exit_code=125,
            )
        if self._scenario == "timeout":
            raise SbxError(
                "sbx.timeout",
                {"args": list(args)},
                f"fake sbx: timeout scenario for {list(args)}",
            )
        if self._delay_ms > 0:
            self._sleep(self._delay_ms / 1000)
        record = self._records.find(args)
        if record is None:
            raise SbxError(
                "sbx.demo_no_record",
                {"args": list(args)},
                f"fake sbx: no record for {list(args)}",
            )
        if raise_on_error and record.exit_code not in (0, None):
            raise SbxError(
                "sbx.command_failed",
                {"args": list(args), "exitCode": record.exit_code},
                f"fake sbx: record {record.source.name} exited with {record.exit_code}",
                raw=record.output_text(),
                exit_code=record.exit_code,
            )
        return record

    def _stream(self, record: SbxRecord, on_output: OutputCallback | None) -> None:
        """Потоковые журналы: строки с метками времени из записи."""
        lines = self._stream_lines
        if self._scenario == "stream" and lines == 0:
            lines = STREAM_DEFAULT_LINES
        if lines <= 0 or on_output is None:
            return
        stamp = record.recorded_at or "1970-01-01T00:00:00Z"
        for index in range(1, lines + 1):
            on_output("stdout", f"[{stamp}] build step {index}/{lines}")
            self._sleep(0.001)

    def _from_record(self, record: SbxRecord, *, what: str) -> Any:
        return parse_json(record.stdout, what=what, raw=record.output_text())

    # --- те же методы, что у SbxClient -------------------------------------

    def version(self, *, on_output: OutputCallback | None = None) -> VersionInfo:
        args = version_args()
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_version(self._from_record(record, what="version"))

    def list_sandboxes(self, *, on_output: OutputCallback | None = None) -> list[SandboxSummary]:
        args = list_sandboxes_args()
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_sandboxes(self._from_record(record, what="ls"))

    def inspect(self, name: str, *, on_output: OutputCallback | None = None) -> SandboxInfo:
        args = inspect_args(name)
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_sandbox_info(self._from_record(record, what="inspect"))

    def list_templates(self, *, on_output: OutputCallback | None = None) -> list[TemplateImage]:
        args = list_templates_args()
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_templates(self._from_record(record, what="template ls"))

    def policy_list(self, *, on_output: OutputCallback | None = None) -> PolicyRules:
        args = policy_list_args()
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_policy_rules(self._from_record(record, what="policy ls"))

    def policy_log(self, limit: int = 20, *, on_output: OutputCallback | None = None) -> PolicyLog:
        args = policy_log_args(limit)
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_policy_log(self._from_record(record, what="policy log"))

    def diagnose(self, *, on_output: OutputCallback | None = None) -> DiagnoseReport:
        args = diagnose_args()
        record = self._emulate_call(args)
        self._stream(record, on_output)
        report = parse_diagnose(self._from_record(record, what="diagnose"))
        # Состояние SSH в памяти подделки видно в проверке ssh-client-config.
        return self.ssh_diagnose_report(report)

    def list_ports(
        self, name: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]:
        args = list_ports_args(name)
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_ports(self._from_record(record, what="port ls"))

    def kit_builder_status(self, *, on_output: OutputCallback | None = None) -> KitBuilderStatus:
        args = kit_builder_status_args()
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_kit_builder_status(record.stdout)

    def kit_validate(
        self, path: str, *, offline: bool = False, on_output: OutputCallback | None = None
    ) -> KitValidateResult:
        args = kit_validate_args(path, offline=offline)
        if self._scenario == "fail-build":
            # Как у настоящего клиента: неудавшаяся сборка — вердикт «не пройдено»,
            # а не ошибка вызова.
            self._sleep_delay()
            return KitValidateResult(raw=FAKE_STDERR_BUILD_FAILED, passed=False)
        # Ненулевой код выхода — вердикт проверки, а не ошибка вызова (как у клиента).
        record = self._emulate_call(args, raise_on_error=False)
        self._stream(record, on_output)
        # Сборка кита может идти долго: записи с потоком отдаются построчно.
        return parse_kit_validate(record.output_text(), exit_code=record.exit_code)

    def cancel_active(self) -> int:
        """Идущих процессов у подделки нет; всегда 0 (совместимость с ``SbxApi``)."""
        return 0

    def _sleep_delay(self) -> None:
        if self._delay_ms > 0:
            self._sleep(self._delay_ms / 1000)
