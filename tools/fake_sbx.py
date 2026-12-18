# Поддельный sbx на месте исполняемого файла (TD-11, WP-1.3.5). Только стандартная
# библиотека. Настоящий код запуска процессов (ProcessRunner, SbxClient) проверяется
# без установленного sbx: тесты подставляют [python, tools/fake_sbx.py] вместо sbx.
#
# Запуск: python tools/fake_sbx.py <аргументы sbx...>
# Окружение:
#   FAKE_SBX_FIXTURES    каталог записей (по умолчанию ../fixtures/sbx от сценария)
#   FAKE_SBX_VARIANT     вариант исхода (файл вида ls--exit125.json); без него
#                        файлы-варианты базовый ответ не затмевают (как RecordStore)
#   FAKE_SBX_DELAY_MS    задержка перед ответом, миллисекунды
#   FAKE_SBX_SCENARIO    fail-build | exit-125 | timeout | stream
#   FAKE_SBX_STREAM_LINES сколько строк потока журнала печатать (с метками времени)
#   FAKE_SBX_ECHO_STDIN  1 — повторить стандартный ввод в оба канала (проверка сокрытия)
#
# Ответ берётся из записи, у которой args совпадают с аргументами запуска;
# воспроизводятся stdout, stderr и exitCode. Неизвестные аргументы — код 2.
# exitCode: null в записи (вызов прерван при записи) воспроизводится как ошибка
# вызова — код 1, как FakeSbx поднимает command_failed.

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


class FakeRecords:
    """Базовые ответы и варианты исходов — та же логика, что в sbx/fixtures.py.

    Файл с ``--`` в имени (``ls--exit125.json``) — вариант исхода: он выбирается
    только явным запросом варианта и базовый ответ не затмевает (порядок
    сортировки glob ничего не решает).
    """

    def __init__(self, directory: Path) -> None:
        self.base: dict[tuple[str, ...], dict] = {}
        self._sources: dict[tuple[str, ...], str] = {}
        self.variants: dict[tuple[str, ...], dict[str, dict]] = {}
        if not directory.is_dir():
            return
        for path in sorted(directory.glob("*.json")):
            try:
                document = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            args = document.get("args")
            if not (isinstance(args, list) and all(isinstance(item, str) for item in args)):
                continue
            variant = _variant_of(path.name)
            if variant is None:
                key = tuple(args)
                existing = self.base.get(key)
                if existing is None or len(path.name) < len(self._sources.get(key, "")):
                    self.base[key] = document
                    self._sources[key] = path.name
            else:
                self.variants.setdefault(tuple(args), {})[variant] = document

    def find(self, args: list[str], *, variant: str | None = None) -> dict | None:
        key = tuple(args)
        if variant is not None:
            return self.variants.get(key, {}).get(variant)
        return self.base.get(key)


def _variant_of(file_name: str) -> str | None:
    """Имя вида ``ls--exit125.json`` даёт вариант ``exit125`` (суффикс после ``--``)."""
    stem = Path(file_name).stem
    if "--" not in stem:
        return None
    return stem.split("--", 1)[1]


def sleep_ms(delay_ms: int) -> None:
    if delay_ms > 0:
        time.sleep(delay_ms / 1000)


def build_command_output(argv: list[str], stdin: bytes) -> str | None:
    """Минимальные ответы конвейера сборки: create, exec, stop, rm, template save/load."""
    del stdin
    if argv[:1] == ["create"] and len(argv) >= 3 and argv[1] == "--name":
        name = argv[2]
        if "--template" in argv:
            return f"Created sandbox {name}\n"
        return (
            "KITS building…\n"
            "✓ assembled kit image ready (cached)\n"
            "sbx-kit-src:kit-abcdef012345\n"
            f"Created sandbox {name}\n"
        )
    if argv[:1] == ["exec"] and len(argv) >= 2:
        return (
            "check-result opencode-version pass opencode v2.5.1\n"
            "check-result dotnet-version pass 10.0.405\n"
            "check-result group.github skip no probe\n"
        )
    if argv[:1] == ["run"] and "--detach" in argv:
        name = ""
        if "--name" in argv:
            index = argv.index("--name")
            if index + 1 < len(argv):
                name = argv[index + 1]
        return f"Started sandbox {name}\n"
    if argv[:1] == ["stop"] and len(argv) >= 2:
        return f"Stopped sandbox {argv[1]}\n"
    if argv[:1] == ["rm"] and len(argv) >= 2:
        return f"Removed sandbox {argv[1]}\n"
    if argv[:2] == ["template", "save"] and len(argv) >= 4:
        return f"Saved template docker.io/library/{argv[3]}\n"
    if argv[:2] == ["template", "load"] and len(argv) >= 3:
        return f"Loaded template {argv[2]}\n"
    if argv[:2] == ["template", "rm"] and len(argv) >= 3:
        return f"Removed template {argv[-1]}\n"
    return None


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

    build_output = build_command_output(argv, stdin)
    if build_output is not None:
        sleep_ms(delay_ms)
        write_stream(sys.stdout, build_output)
        sys.stdout.flush()
        return 0

    variant = env.get("FAKE_SBX_VARIANT") or None
    record = FakeRecords(fixtures_dir()).find(list(argv), variant=variant)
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
    if isinstance(exit_code, int):
        return exit_code
    # exitCode: null — вызов был прерван при записи; мёртвый процесс не может
    # вернуть null, поэтому воспроизводим ошибку вызова (как FakeSbx: command_failed).
    return 1


if __name__ == "__main__":
    sys.exit(main())
