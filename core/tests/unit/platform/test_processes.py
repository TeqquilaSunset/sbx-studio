"""Тесты ProcessRunner: запуск, окружение, кодировка, таймауты, отмена дерева (T-1.3.1, CH-05).

Все процессы — настоящий ProcessRunner против интерпретатора Python; установленного
sbx не требуется (NFR-MAINT-01). Окружение детей без телеметрии — NFR-SEC-13.
"""

from __future__ import annotations

import json
import logging
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import psutil  # type: ignore[import-untyped]
import pytest

from sbx_studio.platform.processes import (
    ADDED_ENV,
    TIMEOUT_FAST_S,
    TIMEOUT_LONG_S,
    TIMEOUT_NORMAL_S,
    CommandEvent,
    ProcessHandle,
    ProcessResult,
    ProcessRunner,
    command_scope,
    current_scope,
)
from sbx_studio.shared.scrubber import MASK, SecretScrubber

MARKER = "sk-probe-marker-0123456789abcdef"

#: Сколько спят процессы в тесте дерева: достаточно долго, чтобы успеть отменить,
#: но не слишком — если отмена сломается, тест не повиснет на вечность.
TREE_SLEEP_SECONDS = 60

#: Сценарии для интерпретатора: вывод в оба канала и код выхода.
ECHO_SCRIPT = (
    "import sys;"
    "print('stdout line');"
    "print('stderr line', file=sys.stderr);"
    "sys.stdout.write(sys.stdin.buffer.read().decode('utf-8', errors='replace'));"
    "raise SystemExit(3)"
)

SLEEP_SCRIPT = "import time; time.sleep({seconds}); print('too late')"


def _script(body: str) -> list[str]:
    return [sys.executable, "-c", body]


def _tree_scripts(tmp_path: Path) -> tuple[list[str], Path]:
    """Родитель -> ребёнок -> внук; каждый пишет свой и детский pid в общий файл."""
    pids_file = tmp_path / "pids.txt"
    child_py = tmp_path / "ch05_child.py"
    child_py.write_text(
        "import os, subprocess, sys, time\n"
        "from pathlib import Path\n"
        "pids_file = Path(sys.argv[1])\n"
        "grand = subprocess.Popen([sys.executable, '-c', "
        f"'import time; time.sleep({TREE_SLEEP_SECONDS})'])\n"
        "with pids_file.open('a', encoding='utf-8') as fh:\n"
        "    fh.write(f'c {os.getpid()} g {grand.pid}\\n')\n"
        f"time.sleep({TREE_SLEEP_SECONDS})\n",
        encoding="utf-8",
    )
    parent_py = tmp_path / "ch05_parent.py"
    parent_py.write_text(
        "import os, subprocess, sys, time\n"
        "from pathlib import Path\n"
        "pids_file = Path(sys.argv[1])\n"
        f"child = subprocess.Popen([sys.executable, r'{child_py}', str(pids_file)])\n"
        "with pids_file.open('a', encoding='utf-8') as fh:\n"
        "    fh.write(f'p {os.getpid()} c {child.pid}\\n')\n"
        f"time.sleep({TREE_SLEEP_SECONDS})\n",
        encoding="utf-8",
    )
    return [sys.executable, str(parent_py), str(pids_file)], pids_file


def _wait_for(predicate: Callable[[], bool], timeout: float = 15.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.05)
    return predicate()


def _tree_pids(pids_file: Path) -> set[int]:
    """Все идентификаторы из файла: свой pid и pid потомка на каждой строке.

    python из venv uv — «трамплин»: pid, возвращённый Popen, не всегда совпадает
    с pid реального интерпретатора, поэтому собираем всё, что записали процессы.
    """
    pids: set[int] = set()
    for line in pids_file.read_text(encoding="utf-8").splitlines():
        pids.update(int(token) for token in line.split() if token.isdigit())
    return pids


def test_run_returns_output_exit_code_and_stdin() -> None:
    runner = ProcessRunner()

    result = runner.run(_script(ECHO_SCRIPT), stdin=MARKER.encode("utf-8"))

    assert isinstance(result, ProcessResult)
    assert result.exit_code == 3
    assert result.stdout == f"stdout line\n{MARKER}"
    assert result.stderr == "stderr line"
    assert result.duration_ms >= 0
    assert not result.cancelled
    assert not result.timed_out


def test_environment_is_inherited_with_two_added_variables(tmp_path: Path) -> None:
    """TD-04: окружение наследуется, добавляются SBX_NO_TELEMETRY=1 и NO_COLOR=1 (CH-18)."""
    script = (
        "import json, os;"
        "print(json.dumps({k: os.environ.get(k)"
        " for k in ('SBX_NO_TELEMETRY', 'NO_COLOR', 'PATH', 'SBX_STUDIO_TEST_VAR')}))"
    )
    env_extra = {"SBX_STUDIO_TEST_VAR": "probe-value"}

    result = ProcessRunner().run(_script(script), env_extra=env_extra)

    assert ADDED_ENV == {"SBX_NO_TELEMETRY": "1", "NO_COLOR": "1"}
    values = json.loads(result.stdout)
    assert values["SBX_NO_TELEMETRY"] == "1"
    assert values["NO_COLOR"] == "1"
    assert values["PATH"]  # наследуется
    assert values["SBX_STUDIO_TEST_VAR"] is None  # чужая переменная не просачивается


def test_sbx_studio_variables_do_not_reach_the_child(monkeypatch: pytest.MonkeyPatch) -> None:
    """10.3.3, NFR-SEC-07: SBX_STUDIO_* (включая пропуск запуска) не попадают в CLI."""
    script = (
        "import json, os;"
        "print(json.dumps(sorted(k for k in os.environ if k.startswith('SBX_STUDIO_'))))"
    )
    monkeypatch.setenv("SBX_STUDIO_BOOTSTRAP", "probe-startup-secret")
    monkeypatch.setenv("SBX_STUDIO_CORE_CMD", "dev-command-value")

    result = ProcessRunner().run(_script(script))

    assert json.loads(result.stdout) == []


def test_stdout_decoded_as_utf8_with_replacement() -> None:
    script = "import sys; sys.stdout.buffer.write(b'a \\xff b'); sys.stdout.flush()"

    result = ProcessRunner().run(_script(script))

    assert "a \ufffd b" in result.stdout
    assert result.exit_code == 0


def test_on_output_receives_lines_from_both_streams() -> None:
    script = (
        "import sys, time;"
        "print('s1'); sys.stdout.flush();"
        "time.sleep(0.05);"
        "print('e1', file=sys.stderr); sys.stderr.flush();"
        "time.sleep(0.05);"
        "print('s2')"
    )
    lines: list[tuple[str, str]] = []
    collect: Callable[[str, str], None] = lambda stream, text: lines.append((stream, text))  # noqa: E731

    result = ProcessRunner().run(_script(script), on_output=collect)

    assert result.exit_code == 0
    assert ("stdout", "s1") in lines
    assert ("stdout", "s2") in lines
    assert ("stderr", "e1") in lines


def test_timeout_kills_process_and_marks_timed_out() -> None:
    runner = ProcessRunner()
    handle = runner.start(_script(SLEEP_SCRIPT.format(seconds=TREE_SLEEP_SECONDS)), timeout=1.0)

    result = handle.wait()

    assert result.timed_out
    assert not result.cancelled
    assert result.exit_code is None
    assert "too late" not in result.stdout
    assert not psutil.pid_exists(handle.pid)


def test_start_returns_handle_and_events_carry_hidden_args() -> None:
    scrubber = SecretScrubber()
    scrubber.register(MARKER)
    events: list[CommandEvent] = []
    runner = ProcessRunner(scrubber=scrubber, on_event=events.append)

    handle = runner.start(_script(ECHO_SCRIPT), stdin=MARKER.encode("utf-8"))
    assert isinstance(handle, ProcessHandle)
    assert handle.pid > 0
    handle.wait()

    phases = [event.phase for event in events]
    assert phases == ["start", "end"]
    start, end = events
    assert start.pid == handle.pid
    assert end.exit_code == 3
    assert end.duration_ms is not None
    # Секрет в аргументах не передавался; если бы передавался — был бы скрыт.
    assert all(MARKER not in event.args for event in events)


def test_arguments_with_secret_are_hidden_in_events() -> None:
    events: list[CommandEvent] = []
    scrubber = SecretScrubber()
    scrubber.register(MARKER)
    # Секрет намеренно передан аргументом: адаптер обязан скрыть его в событиях.
    args = [sys.executable, "-c", "import sys; print(sys.argv)", f"--token={MARKER}"]
    runner = ProcessRunner(scrubber=scrubber, on_event=events.append)

    result = runner.run(args, timeout=TIMEOUT_FAST_S)

    assert result.exit_code == 0
    assert all(MARKER not in " ".join(event.args) for event in events)
    assert any(MASK in " ".join(event.args) for event in events)


def test_raw_stdout_skips_scrubbing_only_for_stdout() -> None:
    """raw_stdout=True: stdout без сокрытия, stderr и наблюдатель — по-прежнему скрыты."""
    secret_like = "gho_" + "a" * 36
    script = f"import sys;print({secret_like!r});print('err {secret_like}', file=sys.stderr)"
    seen: list[tuple[str, str]] = []
    collect: Callable[[str, str], None] = lambda stream, text: seen.append((stream, text))  # noqa: E731
    runner = ProcessRunner(scrubber=SecretScrubber())

    masked = runner.run(_script(script))
    assert masked.stdout == "gho-***"
    assert masked.stderr == "err gho-***"

    raw = runner.run(_script(script), on_output=collect, raw_stdout=True)
    assert raw.stdout == secret_like
    assert raw.stderr == "err gho-***"
    # Сырой stdout наблюдателю не отдаётся: он пишет в журнал.
    assert seen == [("stderr", "err gho-***")]


def test_journal_records_args_after_scrubbing(caplog: pytest.LogCaptureFixture) -> None:
    """NFR-OBS-03: журнал ядра пишет аргументы каждого вызова после сокрытия."""
    args = [sys.executable, "-c", "print('ok')", f"--token={MARKER}"]
    scrubber = SecretScrubber()
    scrubber.register(MARKER)
    runner = ProcessRunner(scrubber=scrubber)

    with caplog.at_level(logging.INFO, logger="sbx_studio.sbx.cmd"):
        result = runner.run(args, timeout=TIMEOUT_FAST_S)

    assert result.exit_code == 0
    messages = [record.getMessage() for record in caplog.records]
    starts = [message for message in messages if message.startswith("start:")]
    assert starts, "runner must log the start of every call"
    assert any("--token" in message for message in starts)  # аргументы присутствуют
    assert all(MARKER not in message for message in messages)
    assert any(MASK in message for message in starts)


def test_stdin_is_always_a_channel_never_a_terminal() -> None:
    """CH-19: CLI всегда запускается с не-терминальным stdin — запросы перезапуска немыслимы."""
    script = "import sys; print('stdin_tty=%s' % sys.stdin.isatty())"

    without_stdin = ProcessRunner().run(_script(script))
    with_stdin = ProcessRunner().run(_script(script), stdin=b"")

    assert "stdin_tty=False" in without_stdin.stdout
    assert "stdin_tty=False" in with_stdin.stdout


def test_wait_with_timeout_only_reads_and_raises_timeout_error() -> None:
    runner = ProcessRunner()
    handle = runner.start(_script(SLEEP_SCRIPT.format(seconds=TREE_SLEEP_SECONDS)))

    with pytest.raises(TimeoutError):
        handle.wait(timeout=0.5)
    assert not handle.cancelled
    # Процесс жив и управляем: отменяем и дожидаемся.
    handle.cancel()
    result = handle.wait()
    assert result.cancelled


def test_cancel_after_completion_is_harmless() -> None:
    runner = ProcessRunner()
    handle = runner.start(_script("print('done')"))
    handle.wait()

    handle.cancel()
    result = handle.wait()

    assert result.exit_code == 0
    assert not result.cancelled


def test_cancel_after_completion_does_not_taskkill_raw_pid(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """P1: отмена завершившейся команды не убивает по сырому PID (переиспользование)."""
    calls: list[list[str]] = []
    real_run = subprocess.run

    def spy(*args: Any, **kwargs: Any) -> Any:
        calls.append([str(arg) for arg in args[0]])
        return real_run(*args, **kwargs)

    monkeypatch.setattr(subprocess, "run", spy)  # тот же объект модуля, что у ядра
    runner = ProcessRunner()
    handle = runner.start(_script("print('done')"))
    result = handle.wait()
    assert result.exit_code == 0

    handle.cancel()

    assert not any(args and args[0] == "taskkill" for args in calls)


def test_verify_tree_killed_ignores_reused_pid(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Чужой процесс на переиспользованном PID не считается сиротой и не ждёт 3 с."""
    from sbx_studio.platform import processes as processes_module

    runner = ProcessRunner()
    handle = runner.start(_script("print('done')"))
    handle.wait()
    execution = handle._execution  # внутреннее состояние — цель именно этого теста
    assert execution._create_time is not None
    monkeypatch.setattr(psutil, "pid_exists", lambda _pid: True)  # тот же объект модуля
    monkeypatch.setattr(
        processes_module,
        "_process_create_time",
        lambda _pid: execution._create_time + 1000.0,
    )

    started = time.monotonic()
    with caplog.at_level(logging.INFO, logger="sbx_studio.sbx.cmd"):
        execution._verify_tree_killed()

    assert time.monotonic() - started < 1.0  # старый код ждал бы ORPHAN_CHECK_TIMEOUT_S
    assert not any("orphan" in record.message for record in caplog.records)


def test_taskkill_skipped_when_pid_reused(monkeypatch: pytest.MonkeyPatch) -> None:
    """Запасной путь: taskkill не выполняется, если PID занят чужим процессом."""
    from sbx_studio.platform import processes as processes_module

    calls: list[list[str]] = []
    real_run = subprocess.run

    def spy(*args: Any, **kwargs: Any) -> Any:
        calls.append([str(arg) for arg in args[0]])
        return real_run(*args, **kwargs)

    monkeypatch.setattr(subprocess, "run", spy)
    runner = ProcessRunner()
    handle = runner.start(_script("print('done')"))
    handle.wait()
    execution = handle._execution
    monkeypatch.setattr(
        processes_module,
        "_process_create_time",
        lambda _pid: (execution._create_time or 0.0) + 1000.0,
    )

    execution._taskkill_tree()

    assert calls == []


def test_cancel_terminates_process_tree_without_orphans(tmp_path: Path) -> None:
    """CH-05: отмена завершает родителя, ребёнка и внука не дольше 5 секунд (NFR-REL-01)."""
    args, pids_file = _tree_scripts(tmp_path)
    runner = ProcessRunner()
    handle = runner.start(args)
    # Обе строки: родитель записал себя и ребёнка, ребёнок — себя и внука.

    def both_lines_written() -> bool:
        if not pids_file.exists():
            return False
        lines = pids_file.read_text(encoding="utf-8").strip().splitlines()
        return len(lines) >= 2

    assert _wait_for(both_lines_written)
    pids = _tree_pids(pids_file)

    started = time.monotonic()
    handle.cancel()
    elapsed = time.monotonic() - started
    result = handle.wait()

    assert result.cancelled
    assert result.exit_code is None
    assert elapsed <= 5.0, f"cancel took {elapsed:.2f}s"
    assert _wait_for(lambda: not any(psutil.pid_exists(pid) for pid in pids), timeout=5.0)
    for pid in pids:
        assert not psutil.pid_exists(pid), f"orphan left behind: pid {pid}"


def test_journal_records_args(caplog: pytest.LogCaptureFixture) -> None:
    """Журнал пишет и начало, и конец вызова с длительностью."""
    with caplog.at_level(logging.INFO, logger="sbx_studio.sbx.cmd"):
        result = ProcessRunner().run(_script("print('ok')"), timeout=TIMEOUT_NORMAL_S)

    assert result.exit_code == 0
    messages = [record.getMessage() for record in caplog.records]
    assert any(message.startswith("start:") for message in messages)
    assert any(message.startswith("end:") for message in messages)


def test_timeout_constants_match_the_documented_classes() -> None:
    """10.5.3: быстрый — 10 с, обычный — 180 с, длительный — 900 с (15 минут)."""
    assert TIMEOUT_FAST_S == 10.0
    assert TIMEOUT_NORMAL_S == 180.0
    assert TIMEOUT_LONG_S == 900.0


def test_runner_registers_process_in_current_command_scope() -> None:
    """Процесс внутри command_scope попадает в область, после выхода из блока — нет (10.6.6)."""
    runner = ProcessRunner()
    inside: ProcessHandle | None = None
    outside: ProcessHandle | None = None
    try:
        assert current_scope() is None
        with command_scope() as scope:
            inside = runner.start(_script(SLEEP_SCRIPT.format(seconds=30)))
            assert inside in scope
            assert current_scope() is scope
        assert current_scope() is None
        outside = runner.start(_script(SLEEP_SCRIPT.format(seconds=30)))

        assert outside not in scope
        assert scope.cancel() == 1
        result = inside.wait()
        assert result.cancelled is True
        assert scope.cancel() == 0
        assert outside.finished is False
    finally:
        for handle in (inside, outside):
            if handle is not None and not handle.finished:
                handle.cancel()
                handle.wait()
