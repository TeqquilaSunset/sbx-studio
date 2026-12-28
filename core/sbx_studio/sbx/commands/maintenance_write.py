"""Команды обслуживания ``sbx`` (T-3.6.5, T-3.6.8, T-3.6.6): ``logout``, ``update``, ``reset``.

Примесь настоящего клиента (``MaintenanceCommands``) запускает команды через
``_run`` хоста (``SbxClient``), примесь подделки (``MaintenanceFake``) отвечает
из записей через хост-методы ``FakeSbx``. Записей этих команд в наборе
демо-режима нет — они меняют состояние ``sbx`` и вживую не записываются
(NFR-SEC-07, ``fixtures/sbx/README.md``): подделка отвечает честным
``sbx.demo_no_record``, а операции обслуживания в демо-режиме CLI не вызывают.

Подтверждение CLI снято флагами (``--yes``, ``--force``): его заменяет
подтверждение в интерфейсе (второй класс — выход и обновление, третий с
двойным вводом слова — сброс). Все три команды долгие (остановка песочниц,
перезапуск демона, удаление каталогов состояния) — длительный класс, 15 минут,
с отменой (``TIMEOUT_LONG_S``, 10.5.3): операцию можно прервать, пока команда
идёт. Вывод возвращается текстом; разбор исхода — дело службы.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING, Protocol

from sbx_studio.platform.processes import TIMEOUT_LONG_S, OutputCallback
from sbx_studio.sbx.commands._results import ensure_ok
from sbx_studio.sbx.fixtures import SbxRecord
from sbx_studio.sbx.parsers import combine_fragments

if TYPE_CHECKING:
    from sbx_studio.platform.processes import ProcessResult
    from sbx_studio.sbx.fixtures import RecordStore


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def logout_args() -> list[str]:
    """``sbx logout --yes``: остановить песочницы и отозвать вход в Docker."""
    return ["logout", "--yes"]


def update_args() -> list[str]:
    """``sbx update --yes``: поставить обновление, скачанное демоном."""
    return ["update", "--yes"]


def reset_args(*, preserve_secrets: bool = False) -> list[str]:
    """``sbx reset --force [--preserve-secrets]``: вернуть ``sbx`` к исходному."""
    args = ["reset", "--force"]
    if preserve_secrets:
        args.append("--preserve-secrets")
    return args


# --- общий протокол и примеси ------------------------------------------------


class MaintenanceApi(Protocol):
    """Команды обслуживания: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def logout(self, *, on_output: OutputCallback | None = None) -> str: ...

    def update(self, *, on_output: OutputCallback | None = None) -> str: ...

    def reset(
        self, *, preserve_secrets: bool = False, on_output: OutputCallback | None = None
    ) -> str: ...

    def cancel_active(self) -> int: ...


class MaintenanceCommands:
    """Примесь настоящего клиента: команды обслуживания на ``_run`` хоста."""

    if TYPE_CHECKING:

        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_LONG_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

    def logout(self, *, on_output: OutputCallback | None = None) -> str:
        args = logout_args()
        result = self._run(args, timeout=TIMEOUT_LONG_S, on_output=on_output)
        ensure_ok(result, args, "logout")
        return combine_fragments(result.stdout, result.stderr)

    def update(self, *, on_output: OutputCallback | None = None) -> str:
        args = update_args()
        result = self._run(args, timeout=TIMEOUT_LONG_S, on_output=on_output)
        ensure_ok(result, args, "update")
        return combine_fragments(result.stdout, result.stderr)

    def reset(
        self, *, preserve_secrets: bool = False, on_output: OutputCallback | None = None
    ) -> str:
        args = reset_args(preserve_secrets=preserve_secrets)
        result = self._run(args, timeout=TIMEOUT_LONG_S, on_output=on_output)
        ensure_ok(result, args, "reset")
        return combine_fragments(result.stdout, result.stderr)


class MaintenanceFake:
    """Примесь подделки: записей нет — честный ``sbx.demo_no_record``.

    Команды обслуживания вживую не записываются, поэтому подделка отвечает
    так же, как примеси настройки окружения и управления демоном.
    """

    if TYPE_CHECKING:
        # Атрибуты хоста (FakeSbx): объявлены только для проверки типов.
        _records: RecordStore

        def _emulate_call(
            self, args: Sequence[str], *, raise_on_error: bool = True
        ) -> SbxRecord: ...

        def _stream(self, record: SbxRecord, on_output: OutputCallback | None) -> None: ...

    def logout(self, *, on_output: OutputCallback | None = None) -> str:
        return self._maintenance_text(logout_args(), on_output)

    def update(self, *, on_output: OutputCallback | None = None) -> str:
        return self._maintenance_text(update_args(), on_output)

    def reset(
        self, *, preserve_secrets: bool = False, on_output: OutputCallback | None = None
    ) -> str:
        return self._maintenance_text(reset_args(preserve_secrets=preserve_secrets), on_output)

    def _maintenance_text(self, args: list[str], on_output: OutputCallback | None) -> str:
        record = self._emulate_call(args)
        self._stream(record, on_output)
        return record.output_text()


__all__ = [
    "MaintenanceApi",
    "MaintenanceCommands",
    "MaintenanceFake",
    "logout_args",
    "reset_args",
    "update_args",
]
