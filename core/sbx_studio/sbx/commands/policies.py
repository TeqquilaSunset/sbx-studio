"""Команды сетевых правил (T-2.6.3): добавить, удалить, журнал песочницы.

Примесь настоящего клиента (``PoliciesCommands``) запускает процессы через
``_run`` хоста (``SbxClient``), примесь подделки (``PoliciesFake``) отвечает
из записей через хост-методы ``FakeSbx``. Аргументы команд меняют правила
только для указанной песочницы (``--sandbox``) — глобальная политика не
трогается. В демо-режиме менять правила нельзя: подделка отвечает
``sbx.demo_no_record``.

Справка CLI (0.56): ресурсы — список через запятую (домены, ``*.``/``**.``,
IP, CIDR, порт через ``:``); ``allow`` по умолчанию TCP, ``deny`` — TCP и UDP;
противоположное решение в той же области отклоняется — сначала удалить
существующее правило командой ``policy rm network``. ``policy ls`` флага
``--sandbox`` не имеет — локальные правила узнаются по полю ``sandbox_id``.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING, Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import (
    TIMEOUT_FAST_S,
    TIMEOUT_NORMAL_S,
    OutputCallback,
    ProcessResult,
)
from sbx_studio.sbx.fixtures import RecordStore, SbxRecord
from sbx_studio.sbx.models import PolicyLog
from sbx_studio.sbx.parsers import (
    SbxError,
    combine_fragments,
    parse_policy_log,
    raw_fragment,
)
from sbx_studio.shared.text import Params


def _resource_arg(resources: Sequence[str] | str) -> str:
    """Ресурсы уходят в CLI одним аргументом через запятую (справка 0.56)."""
    return resources if isinstance(resources, str) else ",".join(resources)


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def policy_allow_args(
    resources: Sequence[str] | str,
    *,
    sandbox: str | None = None,
    protocol: str | None = None,
) -> list[str]:
    args = ["policy", "allow", "network"]
    if sandbox:
        args += ["--sandbox", sandbox]
    if protocol:
        args += ["--protocol", protocol]
    args.append(_resource_arg(resources))
    return args


def policy_deny_args(
    resources: Sequence[str] | str,
    *,
    sandbox: str | None = None,
    protocol: str | None = None,
) -> list[str]:
    args = ["policy", "deny", "network"]
    if sandbox:
        args += ["--sandbox", sandbox]
    if protocol:
        args += ["--protocol", protocol]
    args.append(_resource_arg(resources))
    return args


def policy_remove_args(
    *,
    rule_id: str | None = None,
    resource: str | None = None,
    sandbox: str | None = None,
) -> list[str]:
    args = ["policy", "rm", "network"]
    if sandbox:
        args += ["--sandbox", sandbox]
    if rule_id:
        args += ["--id", rule_id]
    if resource:
        args += ["--resource", resource]
    # Приложение запускает CLI без терминала: без --force удаление ждёт
    # подтверждения и завершается ошибкой (проверено пробой, 7.5).
    args.append("--force")
    return args


def policy_log_for_args(sandbox: str | None, limit: int) -> list[str]:
    args = ["policy", "log"]
    if sandbox:
        args.append(sandbox)
    args += ["--json", "--limit", str(limit)]
    return args


# --- общий протокол и примеси ------------------------------------------------


class PoliciesApi(Protocol):
    """Команды сетевых правил: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def policy_allow(
        self,
        resources: Sequence[str] | str,
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str: ...

    def policy_deny(
        self,
        resources: Sequence[str] | str,
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str: ...

    def policy_remove(
        self,
        *,
        rule_id: str | None = None,
        resource: str | None = None,
        sandbox: str | None = None,
    ) -> str: ...

    def policy_log_for(self, sandbox: str | None, limit: int) -> PolicyLog: ...


class PoliciesCommands:
    """Примесь настоящего клиента: команды сетевых правил на ``_run`` хоста."""

    if TYPE_CHECKING:
        # Атрибуты хоста (SbxClient): объявлены только для проверки типов.
        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

        def _run_and_parse_json(
            self,
            args: Sequence[str],
            *,
            what: str,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> object: ...

    def _policy_change(self, args: list[str], what: str) -> str:
        result = self._run(args, timeout=TIMEOUT_NORMAL_S)
        _ensure_ok(result, args, what)
        return "\n".join(part for part in (result.stdout, result.stderr) if part)

    def policy_allow(
        self,
        resources: Sequence[str] | str,
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str:
        args = policy_allow_args(resources, sandbox=sandbox, protocol=protocol)
        return self._policy_change(args, "policy allow network")

    def policy_deny(
        self,
        resources: Sequence[str] | str,
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str:
        args = policy_deny_args(resources, sandbox=sandbox, protocol=protocol)
        return self._policy_change(args, "policy deny network")

    def policy_remove(
        self,
        *,
        rule_id: str | None = None,
        resource: str | None = None,
        sandbox: str | None = None,
    ) -> str:
        args = policy_remove_args(rule_id=rule_id, resource=resource, sandbox=sandbox)
        return self._policy_change(args, "policy rm network")

    def policy_log_for(self, sandbox: str | None, limit: int) -> PolicyLog:
        payload = self._run_and_parse_json(
            policy_log_for_args(sandbox, limit),
            what="policy log",
            timeout=TIMEOUT_FAST_S,
        )
        return parse_policy_log(payload, raw="")


class PoliciesFake:
    """Примесь подделки: журнал — из записей, менять правила в демо нельзя."""

    if TYPE_CHECKING:
        # Атрибуты хоста (FakeSbx): объявлены только для проверки типов.
        _records: RecordStore

        def _emulate_call(
            self, args: Sequence[str], *, raise_on_error: bool = True
        ) -> SbxRecord: ...

        def _from_record(self, record: SbxRecord, *, what: str) -> object: ...

    def _demo_no_rule_change(self, args: list[str]) -> SbxError:
        return SbxError(
            "sbx.demo_no_record",
            {"args": cast(JsonValue, list(args))},
            f"fake sbx: changing rules is unavailable in demo: {list(args)}",
        )

    def policy_allow(
        self,
        resources: Sequence[str] | str,
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str:
        raise self._demo_no_rule_change(
            policy_allow_args(resources, sandbox=sandbox, protocol=protocol)
        )

    def policy_deny(
        self,
        resources: Sequence[str] | str,
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str:
        raise self._demo_no_rule_change(
            policy_deny_args(resources, sandbox=sandbox, protocol=protocol)
        )

    def policy_remove(
        self,
        *,
        rule_id: str | None = None,
        resource: str | None = None,
        sandbox: str | None = None,
    ) -> str:
        raise self._demo_no_rule_change(
            policy_remove_args(rule_id=rule_id, resource=resource, sandbox=sandbox)
        )

    def policy_log_for(self, sandbox: str | None, limit: int) -> PolicyLog:
        args = policy_log_for_args(sandbox, limit)
        record: SbxRecord | None
        try:
            record = self._emulate_call(args)
        except SbxError as error:
            if error.body.code != "sbx.demo_no_record":
                raise
            # Запись снята для одного предела/без песочницы: в демо-режиме
            # тот же журнал отдаётся для остальных пределов и песочниц.
            record = None
            if sandbox:
                record = self._records.find_prefix(("policy", "log", sandbox))
            if record is None:
                record = self._records.find_prefix(("policy", "log", "--json"))
            if record is None:
                raise
        return parse_policy_log(self._from_record(record, what="policy log"), raw="")


# --- служебное ---------------------------------------------------------------


def _ensure_ok(result: ProcessResult, args: Sequence[str], what: str) -> None:
    """Исход текстовой команды: отмена, таймаут или ненулевой код — ошибка."""
    if result.cancelled:
        raise SbxError(
            "sbx.cancelled",
            {"args": list(args)},
            f"{what}: command was cancelled",
            raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
        )
    if result.timed_out:
        raise SbxError("sbx.timeout", {"args": list(args)}, f"{what}: command timed out")
    if result.exit_code != 0:
        raise SbxError(
            "sbx.command_failed",
            _params(args, result.exit_code),
            f"{what}: sbx exited with code {result.exit_code}",
            raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
            exit_code=result.exit_code,
        )


def _params(args: Sequence[str], exit_code: int | None) -> Params:
    return {"args": cast(JsonValue, list(args)), "exitCode": exit_code}
