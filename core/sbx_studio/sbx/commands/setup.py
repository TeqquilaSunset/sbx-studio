"""Команды настройки окружения адаптера (FR-ONB-05/06, FR-GEN-01).

Примесь настоящего клиента (``SetupCommands``) запускает ``sbx policy init``,
``sbx policy reset`` и ``sbx settings set`` через ``_run`` хоста. Примесь
подделки (``SetupFake``) отвечает из записей через ``_emulate_call``: записей
этих команд в наборе демо-режима нет — действие заканчивается ``sbx.demo_no_record``.
Вывод команд возвращается текстом: разбор признаков (перезапуск демона) —
дело службы.

Настоящая проба v0.56.0 (14.12.2026):
- ``sbx policy init deny-all`` на инициализированной политике завершается
  ошибкой «global network policy is already initialized; reset it first» —
  смена режима требует ``sbx policy reset --force``;
- ``sbx settings set telemetry.disabled true`` при смене значения печатает
  предупреждение «warning: this setting takes effect only after a daemon restart»
  и подсказку «try: sbx daemon restart».
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING, Protocol, cast

from pydantic import JsonValue

from sbx_studio.platform.processes import (
    TIMEOUT_NORMAL_S,
    OutputCallback,
    ProcessResult,
)
from sbx_studio.sbx.fixtures import SbxRecord
from sbx_studio.sbx.parsers import SbxError, combine_fragments, raw_fragment
from sbx_studio.shared.text import Params

if TYPE_CHECKING:
    from sbx_studio.sbx.fixtures import RecordStore


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def policy_init_args(mode: str) -> list[str]:
    return ["policy", "init", mode]


def policy_reset_args(*, force: bool = True) -> list[str]:
    args = ["policy", "reset"]
    if force:
        args.append("--force")
    return args


def settings_set_args(key: str, value: str) -> list[str]:
    return ["settings", "set", key, value]


def format_setting_value(value: str | bool | int | float) -> str:
    """Значение настройки для CLI: булево — строчными ``true``/``false``."""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def settings_set_requires_restart(output: str) -> bool:
    """Требует ли применённая настройка перезапуска демона (по тексту вывода).

    Настоящий CLI печатает «warning: this setting takes effect only after a
    daemon restart» и «try: sbx daemon restart».
    """
    text = output.lower()
    return "daemon restart" in text or "after a daemon restart" in text


# --- общий протокол и примеси ------------------------------------------------


class SetupApi(Protocol):
    """Команды настройки: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def policy_init(self, mode: str, *, on_output: OutputCallback | None = None) -> str: ...

    def policy_reset(
        self, *, force: bool = True, on_output: OutputCallback | None = None
    ) -> str: ...

    def settings_set(
        self,
        key: str,
        value: str | bool | int | float,
        *,
        on_output: OutputCallback | None = None,
    ) -> str: ...


class SetupCommands:
    """Примесь настоящего клиента: команды настройки на ``_run`` хоста."""

    if TYPE_CHECKING:

        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

    def policy_init(self, mode: str, *, on_output: OutputCallback | None = None) -> str:
        args = policy_init_args(mode)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        _ensure_ok(result, args, "policy init")
        return combine_fragments(result.stdout, result.stderr)

    def policy_reset(self, *, force: bool = True, on_output: OutputCallback | None = None) -> str:
        args = policy_reset_args(force=force)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        _ensure_ok(result, args, "policy reset")
        return combine_fragments(result.stdout, result.stderr)

    def settings_set(
        self,
        key: str,
        value: str | bool | int | float,
        *,
        on_output: OutputCallback | None = None,
    ) -> str:
        args = settings_set_args(key, format_setting_value(value))
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        _ensure_ok(result, args, "settings set")
        return combine_fragments(result.stdout, result.stderr)


class SetupFake:
    """Примесь подделки: записей этих команд нет — честный ``sbx.demo_no_record``."""

    if TYPE_CHECKING:
        _records: RecordStore

        def _emulate_call(
            self, args: Sequence[str], *, raise_on_error: bool = True
        ) -> SbxRecord: ...

        def _stream(self, record: SbxRecord, on_output: OutputCallback | None) -> None: ...

    def policy_init(self, mode: str, *, on_output: OutputCallback | None = None) -> str:
        return self._call(policy_init_args(mode), on_output)

    def policy_reset(self, *, force: bool = True, on_output: OutputCallback | None = None) -> str:
        return self._call(policy_reset_args(force=force), on_output)

    def settings_set(
        self,
        key: str,
        value: str | bool | int | float,
        *,
        on_output: OutputCallback | None = None,
    ) -> str:
        return self._call(settings_set_args(key, format_setting_value(value)), on_output)

    def _call(self, args: Sequence[str], on_output: OutputCallback | None) -> str:
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return record.output_text()


# --- служебное ---------------------------------------------------------------


def _ensure_ok(result: ProcessResult, args: Sequence[str], what: str) -> None:
    """Проверяет исход текстовой команды: отменён, таймаут или ненулевой код."""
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


__all__ = [
    "SetupApi",
    "SetupCommands",
    "SetupFake",
    "format_setting_value",
    "policy_init_args",
    "policy_reset_args",
    "settings_set_args",
    "settings_set_requires_restart",
]
