"""SbxClient (T-1.3.2): кодированные ошибки запуска и отмены (P3, P6 ревью).

Запуск настоящего процесса — в контрактных тестах (test_sbx_contract.py);
здесь — разбор исходов без процессов.
"""

from __future__ import annotations

import pytest

from sbx_studio.platform.processes import ProcessResult, ProcessRunner
from sbx_studio.sbx.client import SbxClient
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
