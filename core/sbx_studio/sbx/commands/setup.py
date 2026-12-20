"""Команды настройки окружения адаптера (FR-ONB-05/06, FR-GEN-01).

Примесь настоящего клиента (``SetupCommands``) запускает ``sbx policy init``,
``sbx policy reset``, ``sbx policy refresh``, ``sbx settings set``,
``sbx settings unset`` и читает ``sbx settings get KEY --format json`` через
хоста. Примесь подделки (``SetupFake``) отвечает из записей через
``_emulate_call``: записей команд, меняющих состояние, в наборе демо-режима
нет — действие заканчивается ``sbx.demo_no_record``. Вывод команд возвращается
текстом: разбор признаков (перезапуск демона) — дело службы.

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
from typing import TYPE_CHECKING, Protocol

from sbx_studio.platform.processes import (
    TIMEOUT_FAST_S,
    TIMEOUT_NORMAL_S,
    OutputCallback,
)
from sbx_studio.sbx.commands._results import ensure_ok
from sbx_studio.sbx.commands.diagnostics import SettingEntry, parse_settings_get
from sbx_studio.sbx.fixtures import SbxRecord
from sbx_studio.sbx.parsers import combine_fragments

if TYPE_CHECKING:
    from sbx_studio.platform.processes import ProcessResult
    from sbx_studio.sbx.fixtures import RecordStore


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def policy_init_args(mode: str) -> list[str]:
    return ["policy", "init", mode]


def policy_reset_args(*, force: bool = True) -> list[str]:
    args = ["policy", "reset"]
    if force:
        args.append("--force")
    return args


def policy_refresh_args() -> list[str]:
    """Немедленное применение правил (T-3.2.4): у команды нет машинного вывода."""
    return ["policy", "refresh"]


def settings_set_args(key: str, value: str) -> list[str]:
    return ["settings", "set", key, value]


def settings_get_args(key: str) -> list[str]:
    """Аргументы чтения одной настройки: полная запись (пакет 3.6, FR-SET-02)."""
    return ["settings", "get", key, "--format", "json"]


def settings_unset_args(key: str) -> list[str]:
    return ["settings", "unset", key]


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

    def policy_refresh(self, *, on_output: OutputCallback | None = None) -> str:
        """Применить правила удалённого управления сразу (текст, без JSON)."""

    def settings_set(
        self,
        key: str,
        value: str | bool | int | float,
        *,
        on_output: OutputCallback | None = None,
    ) -> str: ...

    def settings_get(self, key: str, *, on_output: OutputCallback | None = None) -> SettingEntry:
        """Полная запись одной настройки (``sbx settings get KEY --format json``)."""

    def settings_unset(self, key: str, *, on_output: OutputCallback | None = None) -> str:
        """Снять пользовательское переопределение (``sbx settings unset KEY``)."""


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

        def _run_and_parse_json(
            self,
            args: Sequence[str],
            *,
            what: str,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> object: ...

    def policy_init(self, mode: str, *, on_output: OutputCallback | None = None) -> str:
        args = policy_init_args(mode)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "policy init")
        return combine_fragments(result.stdout, result.stderr)

    def policy_reset(self, *, force: bool = True, on_output: OutputCallback | None = None) -> str:
        args = policy_reset_args(force=force)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "policy reset")
        return combine_fragments(result.stdout, result.stderr)

    def policy_refresh(self, *, on_output: OutputCallback | None = None) -> str:
        args = policy_refresh_args()
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "policy refresh")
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
        ensure_ok(result, args, "settings set")
        return combine_fragments(result.stdout, result.stderr)

    def settings_get(self, key: str, *, on_output: OutputCallback | None = None) -> SettingEntry:
        payload = self._run_and_parse_json(
            settings_get_args(key), what="settings get", timeout=TIMEOUT_FAST_S, on_output=on_output
        )
        return parse_settings_get(payload, raw="")

    def settings_unset(self, key: str, *, on_output: OutputCallback | None = None) -> str:
        args = settings_unset_args(key)
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "settings unset")
        return combine_fragments(result.stdout, result.stderr)


class SetupFake:
    """Примесь подделки: ``settings get`` — из записи, остальным записей нет."""

    if TYPE_CHECKING:
        _records: RecordStore

        def _emulate_call(
            self, args: Sequence[str], *, raise_on_error: bool = True
        ) -> SbxRecord: ...

        def _stream(self, record: SbxRecord, on_output: OutputCallback | None) -> None: ...

        def _from_record(self, record: SbxRecord, *, what: str) -> object: ...

    def policy_init(self, mode: str, *, on_output: OutputCallback | None = None) -> str:
        return self._call(policy_init_args(mode), on_output)

    def policy_reset(self, *, force: bool = True, on_output: OutputCallback | None = None) -> str:
        return self._call(policy_reset_args(force=force), on_output)

    def policy_refresh(self, *, on_output: OutputCallback | None = None) -> str:
        return self._call(policy_refresh_args(), on_output)

    def settings_set(
        self,
        key: str,
        value: str | bool | int | float,
        *,
        on_output: OutputCallback | None = None,
    ) -> str:
        return self._call(settings_set_args(key, format_setting_value(value)), on_output)

    def settings_get(self, key: str, *, on_output: OutputCallback | None = None) -> SettingEntry:
        args = settings_get_args(key)
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return parse_settings_get(self._from_record(record, what="settings get"), raw="")

    def settings_unset(self, key: str, *, on_output: OutputCallback | None = None) -> str:
        return self._call(settings_unset_args(key), on_output)

    def _call(self, args: Sequence[str], on_output: OutputCallback | None) -> str:
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return record.output_text()


__all__ = [
    "SetupApi",
    "SetupCommands",
    "SetupFake",
    "format_setting_value",
    "policy_init_args",
    "policy_refresh_args",
    "policy_reset_args",
    "settings_get_args",
    "settings_set_args",
    "settings_set_requires_restart",
    "settings_unset_args",
]
