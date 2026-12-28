"""Автотест с маркером (FR-GEN-05, FR-SEC-03, NFR-SEC-07, NFR-OBS-03).

Настоящий ProcessRunner запускает поддельный sbx; значение-маркер передаётся
только стандартным вводом и повторяется подделкой в оба канала (худший случай:
CLI печатает полученное). После вызова маркера нет: в журнале ядра, в аргументах
CommandEvent, в стандартных выводе и потоке ошибок, во временных файлах.
"""

from __future__ import annotations

import logging
import sys
from pathlib import Path

import pytest

from sbx_studio.platform.processes import CommandEvent, ProcessRunner
from sbx_studio.sbx.client import SbxClient
from sbx_studio.shared.scrubber import MASK, SecretScrubber

REPO_ROOT = Path(__file__).resolve().parents[3]
FAKE_SCRIPT = REPO_ROOT / "tools" / "fake_sbx.py"

MARKER = "sk-probe-MARKER-9876543210abcdefgh"


def test_marker_value_never_leaks_after_real_process_call(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    scrubber = SecretScrubber()
    assert scrubber.register(MARKER) is True
    events: list[CommandEvent] = []
    runner = ProcessRunner(scrubber=scrubber, on_event=events.append)
    client = SbxClient(
        runner=runner,
        executable=[sys.executable, str(FAKE_SCRIPT)],
        env_extra={"FAKE_SBX_ECHO_STDIN": "1"},
    )

    # Временные файлы: процессу подставляется собственный каталог TMP/TEMP,
    # чужие каталоги не затрагиваются.
    temp_dir = tmp_path / "tmp"
    temp_dir.mkdir()
    env = {"FAKE_SBX_ECHO_STDIN": "1", "TMP": str(temp_dir), "TEMP": str(temp_dir)}

    with caplog.at_level(logging.INFO, logger="sbx_studio.sbx.cmd"):
        result = runner.run(
            [*client.prefix(), "version", "--json"],
            stdin=MARKER.encode("utf-8"),
            env_extra=env,
        )

    after_new = [path for path in temp_dir.iterdir() if path.is_file()]

    # Сама подделка печатает маркер в оба канала — сокрытие обязано его убрать.
    assert "stdin:" in result.stdout, "fake was expected to echo its stdin"
    assert MARKER not in result.stdout
    assert MASK in result.stdout
    assert MARKER not in result.stderr
    assert MASK in result.stderr

    # Аргументы событий — со скрытыми значениями; маркер в аргументы не передавался.
    for event in events:
        assert MARKER not in event.args

    # Журнал ядра: аргументы каждого вызова после сокрытия (NFR-OBS-03).
    messages = [record.getMessage() for record in caplog.records]
    assert messages, "core journal must record the call"
    assert all(MARKER not in message for message in messages)

    # Временных файлов с маркером не появилось.
    leaked = [
        path for path in after_new if MARKER in path.read_bytes().decode("utf-8", errors="replace")
    ]
    assert leaked == [], f"marker leaked into temp files: {leaked}"


def test_client_call_with_registered_secret_is_clean(caplog: pytest.LogCaptureFixture) -> None:
    """Зарегистрированный секрет не передаётся аргументами; журнал после сокрытия."""
    scrubber = SecretScrubber()
    scrubber.register(MARKER)
    runner = ProcessRunner(scrubber=scrubber)
    client = SbxClient(
        runner=runner,
        executable=[sys.executable, str(FAKE_SCRIPT)],
        env_extra={"FAKE_SBX_FIXTURES": str(REPO_ROOT / "fixtures" / "sbx")},
    )

    with caplog.at_level(logging.INFO, logger="sbx_studio.sbx.cmd"):
        # list_secrets — команда, к которой в будущем подойдёт значение ключа.
        client.list_secrets()

    messages = [record.getMessage() for record in caplog.records]
    assert messages
    assert all(MARKER not in message for message in messages)
