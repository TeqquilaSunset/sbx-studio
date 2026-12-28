"""Клиент CLI: одна точка вызова ``sbx`` — по методу на команду ранних экранов (T-1.3.2).

``SbxApi`` — общий протокол клиента и подделки (демо-режим, тесты). Исполняемый
файл задаётся адаптеру: строка (имя в PATH или путь) либо префикс из нескольких
аргументов — так тесты подставляют ``[python, tools/fake_sbx.py]`` (TD-11).

Значения ключей передаются только стандартным вводом (NFR-SEC-07); таймауты —
по классам из 10.5.3; строки вывода долгих команд уходят в ``on_output``.
Идущая команда отменяется ``cancel_active`` (остановка дерева процессов); внутри
области команд операции отмена гасит команды только этой операции (10.6.6).
"""

from __future__ import annotations

import threading
from collections.abc import Sequence
from typing import Any, Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import (
    TIMEOUT_FAST_S,
    TIMEOUT_LONG_S,
    TIMEOUT_NORMAL_S,
    CommandScope,
    OutputCallback,
    ProcessHandle,
    ProcessResult,
    ProcessRunner,
    current_scope,
)
from sbx_studio.sbx.commands._results import stderr_only
from sbx_studio.sbx.commands.approvals import ApprovalsApi, ApprovalsCommands
from sbx_studio.sbx.commands.build import BuildApi, BuildCommands
from sbx_studio.sbx.commands.diagnostics import DiagnosticsApi, DiagnosticsCommands
from sbx_studio.sbx.commands.maintenance_read import (
    MaintenanceReadApi,
    MaintenanceReadCommands,
)
from sbx_studio.sbx.commands.maintenance_write import MaintenanceApi, MaintenanceCommands
from sbx_studio.sbx.commands.mcp import McpApi, McpCommands
from sbx_studio.sbx.commands.mcp_oauth import McpOAuthApi, McpOAuthCommands
from sbx_studio.sbx.commands.policies import PoliciesApi, PoliciesCommands
from sbx_studio.sbx.commands.policy_inspect import PolicyInspectApi, PolicyInspectCommands
from sbx_studio.sbx.commands.sandboxes import SandboxesApi, SandboxesCommands
from sbx_studio.sbx.commands.secrets import SecretsApi, SecretsCommands
from sbx_studio.sbx.commands.setup import SetupApi, SetupCommands
from sbx_studio.sbx.commands.skills import SkillsApi, SkillsCommands
from sbx_studio.sbx.commands.ssh import SshApi, SshCommands
from sbx_studio.sbx.commands.volumes import VolumesApi, VolumesCommands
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
    combine_fragments,
    filter_service_templates,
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
    raw_fragment,
)
from sbx_studio.shared.scrubber import hidden_args
from sbx_studio.shared.text import Params

# --- сборка аргументов (общая для клиента и подделки) -----------------------


def version_args() -> list[str]:
    return ["version", "--json"]


def list_sandboxes_args() -> list[str]:
    return ["ls", "--format", "json"]


def inspect_args(name: str) -> list[str]:
    return ["inspect", name, "--format", "json"]


def list_templates_args() -> list[str]:
    return ["template", "ls", "--json"]


def policy_list_args() -> list[str]:
    return ["policy", "ls", "--json"]


def policy_log_args(limit: int) -> list[str]:
    return ["policy", "log", "--json", "--limit", str(limit)]


def diagnose_args() -> list[str]:
    return ["diagnose", "--json"]


def list_ports_args(name: str) -> list[str]:
    return ["port", "ls", name, "--format", "json"]


def kit_builder_status_args() -> list[str]:
    return ["kit", "builder", "status"]


def kit_validate_args(path: str, *, offline: bool = False) -> list[str]:
    args = ["kit", "validate", path]
    if offline:
        args.append("--offline")
    return args


class SbxApi(
    DiagnosticsApi,
    MaintenanceReadApi,
    SetupApi,
    SshApi,
    ApprovalsApi,  # --- пакет 3.2: входящие разрешения ---
    PoliciesApi,
    PolicyInspectApi,  # --- пакет 3.2: проверка, подробности правила, профили ---
    BuildApi,
    SandboxesApi,
    SecretsApi,
    SkillsApi,
    McpOAuthApi,  # --- пакет 3.7: авторизация OAuth MCP-серверов ---
    VolumesApi,
    McpApi,  # --- пакет 3.7: MCP-серверы ---
    MaintenanceApi,  # --- пакет 3.6: выход, обновление, сброс ---
    Protocol,
):
    """Интерфейс адаптера: его реализуют ``SbxClient`` и ``FakeSbx``.

    Команды ранних экранов объявлены здесь; команды диагностики добавлены
    примесью ``DiagnosticsApi`` (пакет ``sbx/commands``, T-2.1.10), команды
    настройки окружения — примесью ``SetupApi`` (онбординг, FR-ONB-05/06),
    команды SSH-доступа — примесью ``SshApi`` (онбординг, FR-ONB-10),
    команды конвейера сборки — примесью ``BuildApi`` (T-2.3.3), команды
    песочниц — примесью ``SandboxesApi`` (T-2.5.3/5/7), команды ключей —
    примесью ``SecretsApi`` (пакет 2.7, FR-SEC-01/02), команды навыков —
    примесью ``SkillsApi`` (пакет 3.7, FR-SKL-01…05), команды MCP-серверов —
    примесью ``McpApi`` (пакет 3.7, FR-MCP-01…06), команды постоянных томов —
    примесью ``VolumesApi`` (пакет 3.7, FR-VOL-01…03), команды
    обслуживания-чтения (место, очистка, журнал демона) — примесью
    ``MaintenanceReadApi`` (пакет 3.6, T-3.6.2/3.6.4), команды проверки
    «что если» и подробностей правила — примесью ``PolicyInspectApi``
    (пакет 3.2, T-3.2.2/3.2.3/3.2.5), команды входящих разрешений — примесью
    ``ApprovalsApi`` (пакет 3.2, T-3.2.1).
    """

    def version(self, *, on_output: OutputCallback | None = None) -> VersionInfo: ...

    def list_sandboxes(
        self, *, on_output: OutputCallback | None = None
    ) -> list[SandboxSummary]: ...

    def inspect(self, name: str, *, on_output: OutputCallback | None = None) -> SandboxInfo: ...

    def list_templates(self, *, on_output: OutputCallback | None = None) -> list[TemplateImage]: ...

    def policy_list(self, *, on_output: OutputCallback | None = None) -> PolicyRules: ...

    def policy_log(
        self, limit: int = 20, *, on_output: OutputCallback | None = None
    ) -> PolicyLog: ...

    def diagnose(self, *, on_output: OutputCallback | None = None) -> DiagnoseReport: ...

    def list_ports(
        self, name: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]: ...

    def kit_builder_status(
        self, *, on_output: OutputCallback | None = None
    ) -> KitBuilderStatus: ...

    def kit_validate(
        self, path: str, *, offline: bool = False, on_output: OutputCallback | None = None
    ) -> KitValidateResult: ...

    def cancel_active(self) -> int:
        """Отменяет идущие сейчас команды (в области операции — только её); число отменённых."""


class SbxClient(
    SetupCommands,
    SshCommands,
    DiagnosticsCommands,
    MaintenanceReadCommands,
    ApprovalsCommands,  # --- пакет 3.2: входящие разрешения ---
    PoliciesCommands,
    PolicyInspectCommands,  # --- пакет 3.2: проверка, подробности правила, профили ---
    BuildCommands,
    SandboxesCommands,
    SecretsCommands,
    SkillsCommands,
    McpOAuthCommands,  # --- пакет 3.7: авторизация OAuth MCP-серверов ---
    VolumesCommands,
    McpCommands,  # --- пакет 3.7: MCP-серверы ---
    MaintenanceCommands,  # --- пакет 3.6: выход, обновление, сброс ---
):
    """Вызывает настоящий ``sbx`` через ProcessRunner и разбирает ответы.

    Идущие команды запоминаются вместе с областью команд операции, чтобы
    потребитель мог отменить их ``cancel_active``: внутри области операции
    отменяются только команды этой операции (10.5.3, 10.6.6).
    Команды диагностики добавлены примесью ``DiagnosticsCommands``, команды
    настройки окружения — примесью ``SetupCommands``, команды SSH-доступа —
    примесью ``SshCommands``, команды конвейера сборки — примесью
    ``BuildCommands``, команды песочниц — примесью ``SandboxesCommands``,
    команды ключей — примесью ``SecretsCommands``, команды навыков — примесью
    ``SkillsCommands``, команды MCP-серверов — примесью ``McpCommands``.
    """

    def __init__(
        self,
        *,
        runner: ProcessRunner,
        executable: str | Sequence[str] = "sbx",
        env_extra: dict[str, str] | None = None,
    ) -> None:
        self._runner = runner
        self._executable = [executable] if isinstance(executable, str) else list(executable)
        self._env_extra = env_extra
        self._active: dict[ProcessHandle, CommandScope | None] = {}
        self._active_lock = threading.Lock()

    def prefix(self) -> list[str]:
        return list(self._executable)

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = TIMEOUT_NORMAL_S,
        on_output: OutputCallback | None = None,
    ) -> ProcessResult:
        try:
            handle = self._runner.start(
                [*self._executable, *args],
                stdin=stdin,
                timeout=timeout,
                env_extra=self._env_extra,
                on_output=on_output,
            )
        except OSError as exc:
            # Исполняемый файл не найден или не запустился: наружу — кодированная
            # ошибка, а не сырой OSError (NFR-REL-05). Значения ключей в текст не
            # попадают: они передаются стандартным вводом (NFR-SEC-07).
            raise SbxError(
                "sbx.start_failed",
                {"args": cast(JsonValue, hidden_args(args)), "reason": type(exc).__name__},
                f"sbx failed to start: {exc}",
            ) from exc
        scope = current_scope()
        with self._active_lock:
            self._active[handle] = scope
        try:
            return handle.wait()
        finally:
            with self._active_lock:
                self._active.pop(handle, None)

    def cancel_active(self) -> int:
        """Завершает деревья незавершённых команд этого клиента.

        Внутри области команд операции (``command_scope``) отменяются только
        процессы этой области — команды параллельных операций и вызовы вне
        операций не затрагиваются. Вне области останавливаются все идущие
        команды клиента. Возвращает число отменённых вызовов; уже завершившиеся
        не считаются. Фоновые подписки (журнал демона в потоке) сюда не входят —
        они завершаются своим событием отмены.
        """
        scope = current_scope()
        with self._active_lock:
            if scope is None:
                running = [handle for handle in self._active if not handle.finished]
            else:
                running = [
                    handle
                    for handle, handle_scope in self._active.items()
                    if handle_scope is scope and not handle.finished
                ]
        for handle in running:
            handle.cancel()
        return len(running)

    def _run_and_parse_json(
        self,
        args: Sequence[str],
        *,
        what: str,
        stdin: bytes | None = None,
        timeout: float | None = TIMEOUT_NORMAL_S,
        on_output: OutputCallback | None = None,
    ) -> Any:
        # Стандартный вывод здесь - JSON-документ, который разбирается: в журнал
        # операции он не пишется (`template ls` даёт около 1000 строк). Строки
        # ошибок идут как прежде, вывод сбойной команды - в теле ошибки.
        result = self._run(args, stdin=stdin, timeout=timeout, on_output=stderr_only(on_output))
        return self._payload(result, args, what)

    def _payload(self, result: ProcessResult, args: Sequence[str], what: str) -> Any:
        """Проверяет исход вызова и разбирает JSON из стандартного вывода."""
        if result.cancelled:
            raise SbxError(
                "sbx.cancelled",
                {"args": cast(JsonValue, hidden_args(args))},
                f"{what}: command was cancelled",
                raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
            )
        if result.timed_out:
            raise SbxError(
                "sbx.timeout",
                {"args": cast(JsonValue, hidden_args(args))},
                f"{what}: command timed out",
            )
        if result.exit_code != 0:
            raise SbxError(
                "sbx.command_failed",
                _params(args, result.exit_code),
                f"{what}: sbx exited with code {result.exit_code}",
                raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
                exit_code=result.exit_code,
            )
        return parse_json(result.stdout, what=what, raw=result.stdout + result.stderr)

    # --- команды ранних экранов --------------------------------------------

    def version(self, *, on_output: OutputCallback | None = None) -> VersionInfo:
        payload = self._run_and_parse_json(
            version_args(), what="version", timeout=TIMEOUT_FAST_S, on_output=on_output
        )
        return parse_version(payload, raw="")

    def list_sandboxes(self, *, on_output: OutputCallback | None = None) -> list[SandboxSummary]:
        payload = self._run_and_parse_json(
            list_sandboxes_args(), what="ls", timeout=TIMEOUT_FAST_S, on_output=on_output
        )
        return parse_sandboxes(payload, raw="")

    def inspect(self, name: str, *, on_output: OutputCallback | None = None) -> SandboxInfo:
        payload = self._run_and_parse_json(
            inspect_args(name), what="inspect", timeout=TIMEOUT_NORMAL_S, on_output=on_output
        )
        return parse_sandbox_info(payload, raw="")

    def list_templates(self, *, on_output: OutputCallback | None = None) -> list[TemplateImage]:
        payload = self._run_and_parse_json(
            list_templates_args(), what="template ls", on_output=on_output
        )
        return filter_service_templates(parse_templates(payload, raw=""))

    def list_all_templates(self, *, on_output: OutputCallback | None = None) -> list[TemplateImage]:
        """Все образы шаблонов, включая служебные сборщика (поиск тега кита по digest)."""
        payload = self._run_and_parse_json(
            list_templates_args(), what="template ls", on_output=on_output
        )
        return parse_templates(payload, raw="")

    def policy_list(self, *, on_output: OutputCallback | None = None) -> PolicyRules:
        payload = self._run_and_parse_json(
            policy_list_args(), what="policy ls", on_output=on_output
        )
        return parse_policy_rules(payload, raw="")

    def policy_log(self, limit: int = 20, *, on_output: OutputCallback | None = None) -> PolicyLog:
        payload = self._run_and_parse_json(
            policy_log_args(limit), what="policy log", on_output=on_output
        )
        return parse_policy_log(payload, raw="")

    def diagnose(self, *, on_output: OutputCallback | None = None) -> DiagnoseReport:
        payload = self._run_and_parse_json(diagnose_args(), what="diagnose", on_output=on_output)
        return parse_diagnose(payload, raw="")

    def list_ports(
        self, name: str, *, on_output: OutputCallback | None = None
    ) -> list[PortMapping]:
        payload = self._run_and_parse_json(
            list_ports_args(name), what="port ls", timeout=TIMEOUT_FAST_S, on_output=on_output
        )
        return parse_ports(payload, raw="")

    def kit_builder_status(self, *, on_output: OutputCallback | None = None) -> KitBuilderStatus:
        """Статус сборщика: машинного флага нет (камень 13) — разбор текста."""
        args = kit_builder_status_args()
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        if result.cancelled:
            raise SbxError(
                "sbx.cancelled",
                {"args": cast(JsonValue, hidden_args(args))},
                "kit builder status was cancelled",
            )
        if result.timed_out:
            raise SbxError("sbx.timeout", _timeout_params(args), "kit builder status timed out")
        if result.exit_code != 0:
            raise SbxError(
                "sbx.command_failed",
                _params(args, result.exit_code),
                f"kit builder status: sbx exited with code {result.exit_code}",
                raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
                exit_code=result.exit_code,
            )
        return parse_kit_builder_status(result.stdout)

    def kit_validate(
        self, path: str, *, offline: bool = False, on_output: OutputCallback | None = None
    ) -> KitValidateResult:
        """Проверка кита; сборка кита через buildx — длительная команда (15 минут, с отменой).

        Отмена не превращается в вердикт «не пройдено»: результат помечается
        ``cancelled=True`` (10.5.3: длительная команда — с отменой).
        """
        args = kit_validate_args(path, offline=offline)
        result = self._run(args, timeout=TIMEOUT_LONG_S, on_output=on_output)
        text = "\n".join(part for part in (result.stdout, result.stderr) if part)
        if result.cancelled:
            return parse_kit_validate(text, exit_code=result.exit_code, cancelled=True)
        if result.timed_out:
            raise SbxError(
                "sbx.timeout",
                _timeout_params(args, TIMEOUT_LONG_S),
                "kit validate timed out",
            )
        return parse_kit_validate(text, exit_code=result.exit_code)


def _params(args: Sequence[str], exit_code: int | None) -> Params:
    """Параметры ошибки: скрытые аргументы и код выхода; список строк валиден как JsonValue."""
    return {"args": cast(JsonValue, hidden_args(args)), "exitCode": exit_code}


def _timeout_params(args: Sequence[str], timeout_seconds: float | None = None) -> Params:
    params: Params = {"args": cast(JsonValue, hidden_args(args))}
    if timeout_seconds is not None:
        params["timeoutSeconds"] = (
            int(timeout_seconds) if float(timeout_seconds).is_integer() else timeout_seconds
        )
    return params


__all__ = [
    "FAKE_STDERR_BUILD_FAILED",
    "FAKE_STDERR_EXIT_125",
    "SbxApi",
    "SbxClient",
    "SbxError",
]
