# Поддельный sbx на месте исполняемого файла (TD-11, WP-1.3.5). Только стандартная
# библиотека. Настоящий код запуска процессов (ProcessRunner, SbxClient) проверяется
# без установленного sbx: тесты подставляют [python, tools/fake_sbx.py] вместо sbx.
#
# Запуск: python tools/fake_sbx.py <аргументы sbx...>
# Окружение:
#   FAKE_SBX_FIXTURES    каталог записей (по умолчанию ../fixtures/sbx от сценария)
#   FAKE_SBX_DELAY_MS    задержка перед ответом, миллисекунды
#   FAKE_SBX_SCENARIO    fail-build | exit-125 | timeout | stream
#   FAKE_SBX_STREAM_LINES сколько строк потока журнала печатать (с метками времени)
#   FAKE_SBX_ECHO_STDIN  1 — повторить стандартный ввод в оба канала (проверка сокрытия)
#
# Ответ берётся из записи, у которой args совпадают с аргументами запуска;
# воспроизводятся stdout, stderr и exitCode. Неизвестные аргументы — код 2.

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

FAKE_STDERR_EXIT_125 = "error: daemon unavailable (exit 125)"
FAKE_STDERR_BUILD_FAILED = "error: build failed: step 3/7 returned non-zero code"
FAKE_STDERR_NO_RECORD = "error: fake_sbx: no record for args"

STREAM_DEFAULT_LINES = 10
STREAM_LINE_PAUSE_S = 0.005
TIMEOUT_SCENARIO_SLEEP_S = 3600.0


def fixtures_dir() -> Path:
    custom = os.environ.get("FAKE_SBX_FIXTURES")
    if custom:
        return Path(custom)
    # По умолчанию — записи репозитория относительно каталога сценария.
    return Path(__file__).resolve().parent.parent / "fixtures" / "sbx"


def write_stream(stream: object, text: str) -> None:
    # Вывод — байтами в UTF-8 (CLI пишет UTF-8 и в канал, проверка CH-18).
    buffer = getattr(stream, "buffer", None)
    if buffer is not None:
        buffer.write(text.encode("utf-8"))
    else:  # pragma: no cover — поток без буфера (запуск не через интерпретатор)
        stream.write(text)  # type: ignore[attr-defined]


def load_records(directory: Path) -> dict[tuple[str, ...], dict]:
    records: dict[tuple[str, ...], dict] = {}
    if not directory.is_dir():
        return records
    for path in sorted(directory.glob("*.json")):
        try:
            document = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        args = document.get("args")
        if isinstance(args, list) and all(isinstance(item, str) for item in args):
            records.setdefault(tuple(args), document)
    return records


def sleep_ms(delay_ms: int) -> None:
    if delay_ms > 0:
        time.sleep(delay_ms / 1000)


def print_stream_lines(record: dict, lines: int) -> None:
    """Строки потока журнала с метками времени из записи."""
    stamp = record.get("recordedAt") if isinstance(record.get("recordedAt"), str) else ""
    if not stamp:
        stamp = "1970-01-01T00:00:00Z"
    for index in range(1, lines + 1):
        write_stream(sys.stdout, f"[{stamp}] build step {index}/{lines}\n")
        sys.stdout.flush()
        time.sleep(STREAM_LINE_PAUSE_S)


def main() -> int:
    argv = sys.argv[1:]
    stdin = sys.stdin.buffer.read()  # всегда закрываем канал: CLI не ждёт терминал

    env = os.environ
    if env.get("FAKE_SBX_ECHO_STDIN") == "1":
        echo = f"stdin: {stdin.decode('utf-8', errors='replace')}\n"
        write_stream(sys.stdout, echo)
        sys.stdout.flush()
        write_stream(sys.stderr, echo)
        sys.stderr.flush()

    if not argv:
        write_stream(sys.stderr, FAKE_STDERR_NO_RECORD + ": <none>\n")
        return 2

    scenario = env.get("FAKE_SBX_SCENARIO") or None
    delay_ms = int(env.get("FAKE_SBX_DELAY_MS") or 0)
    stream_lines = int(env.get("FAKE_SBX_STREAM_LINES") or 0)

    if scenario == "exit-125":
        write_stream(sys.stderr, FAKE_STDERR_EXIT_125 + "\n")
        return 125
    if scenario == "timeout":
        time.sleep(TIMEOUT_SCENARIO_SLEEP_S)  # сценарий ждёт отмены или таймаута вызывающего
        return 0

    record = load_records(fixtures_dir()).get(tuple(argv))
    if record is None:
        write_stream(sys.stderr, f"{FAKE_STDERR_NO_RECORD}: {argv}\n")
        return 2

    if scenario == "fail-build" and argv[:2] == ["kit", "validate"]:
        write_stream(sys.stderr, FAKE_STDERR_BUILD_FAILED + "\n")
        return 1

    sleep_ms(delay_ms)
    if stream_lines > 0 or scenario == "stream":
        print_stream_lines(record, stream_lines if stream_lines > 0 else STREAM_DEFAULT_LINES)

    write_stream(sys.stdout, record.get("stdout") or "")
    write_stream(sys.stderr, record.get("stderr") or "")
    sys.stdout.flush()
    sys.stderr.flush()
    exit_code = record.get("exitCode")
    return exit_code if isinstance(exit_code, int) else 0


if __name__ == "__main__":
    sys.exit(main())
