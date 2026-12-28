"""Команды обслуживания адаптера (T-3.6.5, T-3.6.8, T-3.6.6): аргументы и подделка.

``logout``/``update``/``reset`` — обычные текстовые команды через ``_run`` хоста
с длительным классом (15 минут; остановка песочниц, перезапуск демона, удаление
каталогов идут долго). Подтверждение CLI снято флагами; записей команд в
демо-наборе нет — подделка отвечает ``sbx.demo_no_record``.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.platform.processes import (
    TIMEOUT_LONG_S,
    ProcessResult,
    ProcessRunner,
)
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.commands.maintenance_write import (
    logout_args,
    reset_args,
    update_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.parsers import SbxError

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def test_arg_builders_are_stable() -> None:
    """Аргументы команд обслуживания — контракт с обработчиками операций."""
    assert logout_args() == ["logout", "--yes"]
    assert update_args() == ["update", "--yes"]
    assert reset_args() == ["reset", "--force"]
    assert reset_args(preserve_secrets=True) == ["reset", "--force", "--preserve-secrets"]


class _StubHandle:
    def __init__(self, result: ProcessResult) -> None:
        self._result = result

    def wait(self, timeout: float | None = None) -> ProcessResult:
        del timeout
        return self._result


class _StubRunner:
    """Бегунок-заглушка: отдаёт заданный итог и запоминает аргументы вызовов."""

    def __init__(self, result: ProcessResult) -> None:
        self._result = result
        self.started: list[list[str]] = []

    def start(self, args: Sequence[str], **_kwargs: object) -> _StubHandle:
        self.started.append(list(args))
        return _StubHandle(self._result)


def _result(exit_code: int = 0, stdout: str = "", stderr: str = "") -> ProcessResult:
    return ProcessResult(exit_code=exit_code, stdout=stdout, stderr=stderr, duration_ms=1)


def test_logout_update_reset_are_text_commands_without_timeout() -> None:
    """Команды идут через ``_run`` с классом без таймаута (долгие, но отменяемые)."""
    runner = _StubRunner(_result(stdout="Done"))
    client = SbxClient(runner=cast(ProcessRunner, runner), executable="sbx")

    assert client.logout() == "Done"
    assert client.update() == "Done"
    assert client.reset() == "Done"
    assert client.reset(preserve_secrets=True) == "Done"
    assert runner.started == [
        ["sbx", "logout", "--yes"],
        ["sbx", "update", "--yes"],
        ["sbx", "reset", "--force"],
        ["sbx", "reset", "--force", "--preserve-secrets"],
    ]


def test_maintenance_command_failure_gives_command_failed() -> None:
    runner = _StubRunner(_result(exit_code=1, stderr="update: nothing downloaded"))
    client = SbxClient(runner=cast(ProcessRunner, runner), executable="sbx")

    with pytest.raises(SbxError) as exc:
        client.update()
    assert exc.value.body.code == "sbx.command_failed"
    assert exc.value.body.params.get("exitCode") == 1
    assert "nothing downloaded" in exc.value.body.output


def test_maintenance_commands_use_cancellable_timeout_class() -> None:
    """Класс таймаута — долгие команды: 15 минут, но с отменой (10.5.3)."""
    seen: list[float | None] = []

    class _RecordingRunner(_StubRunner):
        def start(self, args: Sequence[str], **kwargs: object) -> _StubHandle:
            seen.append(cast("float | None", kwargs.get("timeout")))
            return super().start(args, **kwargs)

    runner = _RecordingRunner(_result())
    client = SbxClient(runner=cast(ProcessRunner, runner), executable="sbx")
    client.logout()
    client.update()
    client.reset()
    assert seen == [TIMEOUT_LONG_S, TIMEOUT_LONG_S, TIMEOUT_LONG_S]
    assert TIMEOUT_LONG_S == 900.0


def test_maintenance_answers_from_synthetic_records() -> None:
    """Записи команд обслуживания — синтетические (состояние `sbx` не меняется):
    подделка отвечает из них, без обращения к настоящему CLI."""
    fake = FakeSbx(RecordStore(FIXTURES))
    assert "Signed out" in fake.logout()
    assert "update" in fake.update().lower()
    assert "reset" in fake.reset().lower()
    assert "secrets kept" in fake.reset(preserve_secrets=True)
