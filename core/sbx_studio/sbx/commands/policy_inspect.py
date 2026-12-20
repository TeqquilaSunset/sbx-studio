"""Команды проверки «что если», подробностей правила и профилей (T-3.2.2…T-3.2.5).

Примесь настоящего клиента (``PolicyInspectCommands``) запускает процессы через
``_run`` хоста (``SbxClient``), примесь подделки (``PolicyInspectFake``)
отвечает из записей через хост-методы ``FakeSbx``.

``policy check network|http --json [--sandbox ИМЯ] [--protocol tcp|udp]
[--method M] ЦЕЛЬ`` выходит с кодом 1 при отказе — это результат проверки, а не
сбой; коды 0 и 1 разбираются как ответ, прочие ненулевые — ``SbxError``.
``policy inspect <селектор> --json`` выходит с кодом 1 с текстом ``policy or
rule not found``, когда ни правила, ни политики нет — метод возвращает
``None``; прочие ненулевые коды — ``SbxError``. ``policy profile ls --json`` —
обычное чтение.

В демо-режиме ответы из записей: для записанных целей — как записано; для
прочих целей проверки — отказ по умолчанию по образцу записи
``policy-check-network-global.json`` (подставляются цель и контекст); карточка
правила для идентификаторов из записи ``policy-ls.json`` собирается из правила
списка; профили — из записи ``policy-profile-ls.json``.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import TYPE_CHECKING, Protocol

from sbx_studio.platform.processes import (
    TIMEOUT_FAST_S,
    TIMEOUT_NORMAL_S,
    OutputCallback,
    ProcessResult,
)
from sbx_studio.sbx.commands._results import command_params
from sbx_studio.sbx.fixtures import RecordStore, SbxRecord
from sbx_studio.sbx.models import PolicyCheckAnswer, PolicyInspectAnswer, PolicyProfiles
from sbx_studio.sbx.parsers import (
    SbxError,
    combine_fragments,
    parse_json,
    parse_policy_check,
    parse_policy_inspect,
    parse_policy_profiles,
    parse_policy_rules,
    raw_fragment,
)

#: Запись-образец отказа по умолчанию (контракт «Демо-режим»); аргументы записи
#: ``policy-check-network-global.json``. Дублирует ``policy_list_args`` клиента:
#: примеси не импортируют ``sbx.client`` (он сам импортирует примеси).
_DEFAULT_DENY_ARGS = ("policy", "check", "network", "--json", "api.openai.com")

#: Запись списка правил для демо-карточек (аргументы записи ``policy-ls.json``).
_POLICY_LIST_ARGS = ("policy", "ls", "--json")

_POLICY_NOT_FOUND = re.compile(r"policy or rule not found")


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def _with_default_port(target: str) -> str:
    """Голому хосту и адресу — порт 443, как отвечает CLI (записи: ``host:443``).

    Форма ``host:port`` и адрес IPv6 (несколько двоеточий) остаются как есть.
    """
    _host, separator, _port = target.rpartition(":")
    return f"{target}:443" if not separator else target


def policy_check_args(
    kind: str,
    target: str,
    *,
    sandbox: str | None = None,
    method: str | None = None,
    protocol: str | None = None,
) -> list[str]:
    """Аргументы ``policy check``: ``--json`` сразу после вида, цель — последней."""
    args = ["policy", "check", kind, "--json"]
    if sandbox:
        args += ["--sandbox", sandbox]
    if protocol:
        args += ["--protocol", protocol]
    if method:
        args += ["--method", method]
    args.append(target)
    return args


def policy_inspect_args(rule_id: str) -> list[str]:
    return ["policy", "inspect", rule_id, "--json"]


def policy_profiles_args() -> list[str]:
    return ["policy", "profile", "ls", "--json"]


def _ensure_started(result: ProcessResult, args: list[str], what: str) -> None:
    """Отмена и таймаут — сбои вызова; код выхода проверяет вызывающий."""
    if result.cancelled:
        raise SbxError(
            "sbx.cancelled",
            {"args": list(args)},
            f"{what}: command was cancelled",
            raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
        )
    if result.timed_out:
        raise SbxError("sbx.timeout", {"args": list(args)}, f"{what}: command timed out")


def _command_failed(result: ProcessResult, args: list[str], what: str) -> SbxError:
    return SbxError(
        "sbx.command_failed",
        command_params(args, result.exit_code),
        f"{what}: sbx exited with code {result.exit_code}",
        raw=raw_fragment(combine_fragments(result.stderr, result.stdout)),
        exit_code=result.exit_code,
    )


def _record_failed(record: SbxRecord, args: list[str], what: str) -> SbxError:
    """Тот же сбой для подделки: у записи есть код выхода и выводы."""
    return SbxError(
        "sbx.command_failed",
        command_params(args, record.exit_code),
        f"fake sbx: record {record.source.name} exited with {record.exit_code}",
        raw=record.output_text(),
        exit_code=record.exit_code,
    )


# --- общий протокол и примеси ------------------------------------------------


class PolicyInspectApi(Protocol):
    """Команды проверки, подробностей и профилей: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def policy_check(
        self,
        kind: str,
        target: str,
        *,
        sandbox: str | None = None,
        method: str | None = None,
        protocol: str | None = None,
    ) -> PolicyCheckAnswer: ...

    def policy_inspect(self, rule_id: str) -> PolicyInspectAnswer | None:
        """Карточка правила; ``None`` — CLI не нашёл ни правила, ни политики."""
        ...

    def policy_profiles(self) -> PolicyProfiles: ...


class PolicyInspectCommands:
    """Примесь настоящего клиента: команды проверки на ``_run`` хоста."""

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

    def policy_check(
        self,
        kind: str,
        target: str,
        *,
        sandbox: str | None = None,
        method: str | None = None,
        protocol: str | None = None,
    ) -> PolicyCheckAnswer:
        args = policy_check_args(kind, target, sandbox=sandbox, method=method, protocol=protocol)
        result = self._run(args, timeout=TIMEOUT_FAST_S)
        _ensure_started(result, args, "policy check")
        if result.exit_code not in (0, 1):
            raise _command_failed(result, args, "policy check")
        raw = combine_fragments(result.stderr, result.stdout)
        payload = parse_json(result.stdout, what="policy check", raw=raw)
        return parse_policy_check(payload, raw=raw)

    def policy_inspect(self, rule_id: str) -> PolicyInspectAnswer | None:
        args = policy_inspect_args(rule_id)
        result = self._run(args, timeout=TIMEOUT_FAST_S)
        _ensure_started(result, args, "policy inspect")
        if result.exit_code == 1 and _POLICY_NOT_FOUND.search(result.stderr):
            return None
        if result.exit_code != 0:
            raise _command_failed(result, args, "policy inspect")
        raw = combine_fragments(result.stderr, result.stdout)
        payload = parse_json(result.stdout, what="policy inspect", raw=raw)
        return parse_policy_inspect(payload, raw=raw)

    def policy_profiles(self) -> PolicyProfiles:
        args = policy_profiles_args()
        result = self._run(args, timeout=TIMEOUT_FAST_S)
        _ensure_started(result, args, "policy profile ls")
        if result.exit_code != 0:
            raise _command_failed(result, args, "policy profile ls")
        raw = combine_fragments(result.stderr, result.stdout)
        payload = parse_json(result.stdout, what="policy profile ls", raw=raw)
        return parse_policy_profiles(payload, raw=raw)


class PolicyInspectFake:
    """Примесь подделки: ответы из записей, для прочих целей — отказ по умолчанию."""

    if TYPE_CHECKING:
        # Атрибуты хоста (FakeSbx): объявлены только для проверки типов.
        _records: RecordStore

        def _emulate_call(
            self, args: Sequence[str], *, raise_on_error: bool = True
        ) -> SbxRecord: ...

        def _from_record(self, record: SbxRecord, *, what: str) -> object: ...

    def policy_check(
        self,
        kind: str,
        target: str,
        *,
        sandbox: str | None = None,
        method: str | None = None,
        protocol: str | None = None,
    ) -> PolicyCheckAnswer:
        args = policy_check_args(kind, target, sandbox=sandbox, method=method, protocol=protocol)
        try:
            record = self._emulate_call(args, raise_on_error=False)
        except SbxError as error:
            if error.body.code != "sbx.demo_no_record":
                raise
            # Записи для этих аргументов нет: отказ по умолчанию по образцу
            # записи policy-check-network-global.json (контракт «Демо-режим»).
            return self._default_deny(kind, target, sandbox=sandbox, method=method)
        raw = record.output_text()
        payload = parse_json(record.stdout, what="policy check", raw=raw)
        return parse_policy_check(payload, raw=raw)

    def _default_deny(
        self, kind: str, target: str, *, sandbox: str | None, method: str | None
    ) -> PolicyCheckAnswer:
        pattern = self._records.find(_DEFAULT_DENY_ARGS)
        if pattern is None:
            raise SbxError(
                "sbx.demo_no_record",
                {"args": list(_DEFAULT_DENY_ARGS)},
                f"fake sbx: no record for {list(_DEFAULT_DENY_ARGS)}",
            )
        raw = pattern.output_text()
        base = parse_policy_check(parse_json(pattern.stdout, what="policy check", raw=raw), raw=raw)
        return PolicyCheckAnswer(
            allowed=False,
            action=base.action,
            # Контекст подставляется по запросу: глобальный или песочницы.
            context="global" if not sandbox else f"sandbox:{sandbox}",
            deny_kind=base.deny_kind,
            governance_active=base.governance_active,
            method=(method or "GET") if kind == "http" else None,
            reason=base.reason,
            resource_type=base.resource_type,
            # Порт демо не разрешает: подставляется цель, как её задали, —
            # голому хосту и адресу CLI сам добавляет 443 (записи: `host:443`).
            resource_value=_with_default_port(target),
            rule=None,
            target=_with_default_port(target),
            type=kind,
        )

    def policy_inspect(self, rule_id: str) -> PolicyInspectAnswer | None:
        args = policy_inspect_args(rule_id)
        try:
            record = self._emulate_call(args, raise_on_error=False)
        except SbxError as error:
            if error.body.code != "sbx.demo_no_record":
                raise
            # Отдельной записи inspect нет: карточка собирается из правила
            # списка для идентификаторов из записи policy-ls.json.
            return self._rule_from_list(rule_id)
        if record.exit_code == 1 and _POLICY_NOT_FOUND.search(record.stderr):
            return None
        if record.exit_code not in (0, None):
            raise _record_failed(record, args, "policy inspect")
        raw = record.output_text()
        payload = parse_json(record.stdout, what="policy inspect", raw=raw)
        return parse_policy_inspect(payload, raw=raw)

    def _rule_from_list(self, rule_id: str) -> PolicyInspectAnswer | None:
        record = self._records.find(_POLICY_LIST_ARGS)
        if record is None:
            return None
        rules = parse_policy_rules(self._from_record(record, what="policy ls"), raw="")
        rule = next((item for item in rules.rules if item.id == rule_id), None)
        if rule is None:
            return None
        return PolicyInspectAnswer(
            selected="rule",
            # В имени политика CLI повторяет свой идентификатор.
            policy_name=rule.policy_id,
            policy_id=rule.policy_id,
            rules=[rule],
        )

    def policy_profiles(self) -> PolicyProfiles:
        args = policy_profiles_args()
        record = self._emulate_call(args)
        return parse_policy_profiles(self._from_record(record, what="policy profile ls"), raw="")


__all__ = [
    "PolicyInspectApi",
    "PolicyInspectCommands",
    "PolicyInspectFake",
    "policy_check_args",
    "policy_inspect_args",
    "policy_profiles_args",
]
