"""Команды SSH-доступа к песочницам: ``sbx setup ssh`` и ``setup ssh remove`` (FR-ONB-10).

Примесь настоящего клиента (``SshCommands``) запускает команды через ``_run``
хоста (``SbxClient``); успех — код выхода 0 (``ensure_ok``). Обе команды меняют
файлы в домашнем каталоге пользователя: ``sbx setup ssh`` добавляет в
``~/.ssh/config`` строку включения сгенерированного файла и записывает
``known_hosts``; ``sbx setup ssh remove`` удаляет настройку, сохраняя
песочницы. В справке sbx 0.57.0 обе команды помечены EXPERIMENTAL.

Примесь подделки (``SshFake``) в демо-режиме печатает служебные строки, файлы
пользователя не трогает и хранит состояние «настроено» в памяти; отчёт
``diagnose`` подделки отражает это состояние в проверке ``ssh-client-config``,
поэтому операция и живой факт мастера в демо-режиме сходятся.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import TYPE_CHECKING, Protocol

from sbx_studio.platform.processes import (
    TIMEOUT_NORMAL_S,
    OutputCallback,
)
from sbx_studio.sbx.commands._results import ensure_ok
from sbx_studio.sbx.models import DiagnoseReport

if TYPE_CHECKING:
    from sbx_studio.platform.processes import ProcessResult

#: Идентификатор проверки ``sbx diagnose``, по которой видно настройку SSH.
SSH_DIAGNOSE_CHECK_ID = "ssh-client-config"

#: Служебные строки подделки: настройка и отмена (технические тексты — английские).
_FAKE_SETUP_LINES: tuple[str, ...] = (
    "setup ssh: writing generated SSH config (demo, in memory)",
    "setup ssh: SSH config is configured (demo, no files changed)",
)
_FAKE_REMOVE_LINES: tuple[str, ...] = (
    "setup ssh remove: removing generated SSH config (demo, in memory)",
    "setup ssh remove: SSH config removed, sandboxes kept (demo, no files changed)",
)


# --- сборка аргументов (общая для клиента и подделки) -----------------------


def setup_ssh_args() -> list[str]:
    return ["setup", "ssh"]


def setup_ssh_remove_args() -> list[str]:
    return ["setup", "ssh", "remove"]


# --- общий протокол и примеси ------------------------------------------------


class SshApi(Protocol):
    """Команды SSH-доступа: их реализуют ``SbxClient`` и ``FakeSbx``."""

    def setup_ssh(self, *, on_output: OutputCallback | None = None) -> None: ...

    def remove_ssh(self, *, on_output: OutputCallback | None = None) -> None: ...


class SshCommands:
    """Примесь настоящего клиента: команды SSH-доступа на ``_run`` хоста."""

    if TYPE_CHECKING:

        def _run(
            self,
            args: Sequence[str],
            *,
            stdin: bytes | None = None,
            timeout: float | None = TIMEOUT_NORMAL_S,
            on_output: OutputCallback | None = None,
        ) -> ProcessResult: ...

    def setup_ssh(self, *, on_output: OutputCallback | None = None) -> None:
        args = setup_ssh_args()
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "setup ssh")

    def remove_ssh(self, *, on_output: OutputCallback | None = None) -> None:
        args = setup_ssh_remove_args()
        result = self._run(args, timeout=TIMEOUT_NORMAL_S, on_output=on_output)
        ensure_ok(result, args, "setup ssh remove")


class SshFake:
    """Примесь подделки: состояние «настроено» в памяти, файлы не меняются."""

    #: Состояние настройки в памяти: ``None`` — как в записи ``diagnose``.
    _ssh_configured: bool | None = None

    @property
    def ssh_configured(self) -> bool | None:
        """Состояние «настроено» в памяти; ``None`` — ещё не менялось."""
        return self._ssh_configured

    def setup_ssh(self, *, on_output: OutputCallback | None = None) -> None:
        self._emit_lines(on_output, _FAKE_SETUP_LINES)
        self._ssh_configured = True

    def remove_ssh(self, *, on_output: OutputCallback | None = None) -> None:
        self._emit_lines(on_output, _FAKE_REMOVE_LINES)
        self._ssh_configured = False

    def ssh_diagnose_report(self, report: DiagnoseReport) -> DiagnoseReport:
        """Отражает состояние в памяти в проверке ``ssh-client-config`` отчёта.

        Пока состояние не менялось (``None``), отчёт остаётся как в записи;
        после настройки — ``pass``, после отмены — ``fail``.
        """
        state = self._ssh_configured
        if state is None:
            return report
        status = "pass" if state else "fail"
        message = "configured" if state else "not configured"
        checks = [
            check.model_copy(update={"status": status, "message": message})
            if check.id == SSH_DIAGNOSE_CHECK_ID
            else check
            for check in report.checks
        ]
        return report.model_copy(update={"checks": checks})

    def _emit_lines(self, on_output: OutputCallback | None, lines: Sequence[str]) -> None:
        if on_output is None:
            return
        for line in lines:
            on_output("stdout", line)


__all__ = [
    "SSH_DIAGNOSE_CHECK_ID",
    "SshApi",
    "SshCommands",
    "SshFake",
    "setup_ssh_args",
    "setup_ssh_remove_args",
]
