"""SbxClient (T-1.3.2): кодированные ошибки запуска и отмены (P3, P6 ревью).

Запуск настоящего процесса — в контрактных тестах (test_sbx_contract.py);
здесь — разбор исходов без процессов.
"""

from __future__ import annotations

import asyncio
import sys
import time
from pathlib import Path

import pytest

from sbx_studio.platform.processes import ProcessResult, ProcessRunner, command_scope
from sbx_studio.sbx.client import SbxClient
from sbx_studio.sbx.models import KitValidateResult
from sbx_studio.sbx.parsers import SbxError


def test_missing_executable_raises_start_failed() -> None:
    """P3: отсутствующий исполняемый файл — SbxError, а не сырой OSError (NFR-REL-05)."""
    client = SbxClient(runner=ProcessRunner(), executable="missing-sbx-xyz")

    with pytest.raises(SbxError) as excinfo:
        client.version()

    assert excinfo.value.body.code == "sbx.start_failed"
    assert excinfo.value.body.params["reason"] == "FileNotFoundError"


def test_missing_executable_error_reaches_kit_validate_too() -> None:
    """Все команды идут через одну точку запуска: сбой старта кодируется одинаково."""
    client = SbxClient(runner=ProcessRunner(), executable="missing-sbx-xyz")

    with pytest.raises(SbxError) as excinfo:
        client.kit_validate("./kit")

    assert excinfo.value.body.code == "sbx.start_failed"


def test_payload_cancelled_is_encoded_error() -> None:
    """P6a: отмена — sbx.cancelled, а не command_failed с exitCode null."""
    client = SbxClient(runner=ProcessRunner(), executable="sbx")
    result = ProcessResult(exit_code=None, stdout="", stderr="", duration_ms=1, cancelled=True)

    with pytest.raises(SbxError) as excinfo:
        client._payload(result, ["ls", "--format", "json"], "ls")  # внутренний разбор исхода

    assert excinfo.value.body.code == "sbx.cancelled"


def test_payload_timed_out_keeps_timeout_code() -> None:
    client = SbxClient(runner=ProcessRunner(), executable="sbx")
    result = ProcessResult(exit_code=None, stdout="", stderr="", duration_ms=1, timed_out=True)

    with pytest.raises(SbxError) as excinfo:
        client._payload(result, ["ls"], "ls")  # приватный метод — проверяем именно его

    assert excinfo.value.body.code == "sbx.timeout"


def test_payload_cancelled_takes_precedence_over_timed_out() -> None:
    client = SbxClient(runner=ProcessRunner(), executable="sbx")
    result = ProcessResult(
        exit_code=None, stdout="", stderr="", duration_ms=1, cancelled=True, timed_out=True
    )

    with pytest.raises(SbxError) as excinfo:
        client._payload(result, ["ls"], "ls")  # приватный метод — проверяем именно его

    assert excinfo.value.body.code == "sbx.cancelled"


# --- область команд операции (10.6.6) ------------------------------------------


def _scope_script(marker_dir: Path, *, kit_wait_s: str) -> str:
    """Скрипт-заглушка: пишет файл-метку и ждёт; ``kit`` ждёт меньше ``version``."""
    return (
        "import os, pathlib, sys, time\n"
        "command = sys.argv[1]\n"
        f"pathlib.Path({str(marker_dir)!r}, command).write_text('started')\n"
        "if command == 'kit':\n"
        f"    time.sleep(float({kit_wait_s!r}))\n"
        "    print('ok')\n"
        "else:\n"
        "    time.sleep(30)\n"
    )


async def _wait_marker(path: Path, timeout: float = 15.0) -> None:
    deadline = time.monotonic() + timeout
    while not path.exists():
        if time.monotonic() > deadline:
            raise AssertionError(f"marker {path.name} did not appear in time")
        await asyncio.sleep(0.01)


async def test_cancel_active_in_scope_stops_only_that_scopes_command(tmp_path: Path) -> None:
    """Отмена в области A гасит процесс A; процесс B другой области завершается штатно."""
    marker_dir = tmp_path / "markers"
    marker_dir.mkdir()
    client = SbxClient(
        runner=ProcessRunner(),
        executable=[sys.executable, "-c", _scope_script(marker_dir, kit_wait_s="0.8")],
    )
    errors: list[SbxError] = []
    results: list[KitValidateResult] = []

    def call_version() -> None:
        try:
            client.version()
        except SbxError as error:
            errors.append(error)

    def call_kit() -> None:
        results.append(client.kit_validate("./kit"))

    with command_scope():
        task_a = asyncio.create_task(asyncio.to_thread(call_version))
        await _wait_marker(marker_dir / "version")
        with command_scope():
            task_b = asyncio.create_task(asyncio.to_thread(call_kit))
            await _wait_marker(marker_dir / "kit")
        # Контекст снова — область A: отменяется только её процесс.
        cancelled = await asyncio.to_thread(client.cancel_active)
    await task_a
    await task_b

    assert cancelled == 1
    assert len(errors) == 1 and errors[0].body.code == "sbx.cancelled"
    assert len(results) == 1
    assert results[0].cancelled is False
    assert results[0].raw == "ok"


async def test_cancel_active_without_scope_stops_all_client_commands(tmp_path: Path) -> None:
    """Вне области команд cancel_active останавливает все идущие процессы клиента."""
    marker_dir = tmp_path / "markers"
    marker_dir.mkdir()
    client = SbxClient(
        runner=ProcessRunner(),
        executable=[sys.executable, "-c", _scope_script(marker_dir, kit_wait_s="30")],
    )
    errors: list[SbxError] = []
    results: list[KitValidateResult] = []

    def call_version() -> None:
        try:
            client.version()
        except SbxError as error:
            errors.append(error)

    def call_kit() -> None:
        results.append(client.kit_validate("./kit"))

    task_a = asyncio.create_task(asyncio.to_thread(call_version))
    task_b = asyncio.create_task(asyncio.to_thread(call_kit))
    await _wait_marker(marker_dir / "version")
    await _wait_marker(marker_dir / "kit")

    cancelled = await asyncio.to_thread(client.cancel_active)
    await task_a
    await task_b

    assert cancelled == 2
    assert len(errors) == 1 and errors[0].body.code == "sbx.cancelled"
    assert len(results) == 1
    assert results[0].cancelled is True
