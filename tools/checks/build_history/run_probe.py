"""Проба истории сборок на сборщике приложения (CH-28, 17.12.2026).

Только чтение: перечисляет записи ``docker buildx history`` на сборщике ``sbx-studio``
(его создаёт ядро при первой сборке — ``core/sbx_studio/platform/builder.py``), снимает
карточку последней записи, хвост журнала и размер трассировки. Ничего не удаляет и не
экспортирует. Локальные пути в выводе закрываются.

Запуск из корня репозитория:

    uv run --no-project --python 3.12 python tools/checks/build_history/run_probe.py

Нужны запущенный Docker Desktop и хотя бы одна сборка приложения на сборщике.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys

BUILDER = "sbx-studio"

sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def docker(*args: str, timeout: float = 120) -> tuple[int, str, str]:
    proc = subprocess.run(
        ["docker", *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        stdin=subprocess.DEVNULL,
        check=False,
    )
    return proc.returncode, proc.stdout, proc.stderr


def mask_home(text: str) -> str:
    """Закрывает имя пользователя в локальных путях (поле ``Context`` записи)."""
    return re.sub(
        r"(?i)([a-z]:\\users\\|/c/users/|/home/)[^\\/\s\"']+",
        lambda match: match.group(1) + "<user>",
        text,
    )


def main() -> int:
    _, out, _ = docker("buildx", "version")
    print(f"buildx: {out.splitlines()[0] if out.splitlines() else '?'}")

    code, out, err = docker("buildx", "history", "ls", "--builder", BUILDER)
    if code != 0:
        print(f"history ls: код {code}\n{mask_home(err or out)}")
        return 1
    print(f"== history ls --builder {BUILDER}\n{out.rstrip()}")
    refs = [line.split()[0] for line in out.splitlines()[1:] if line.strip()]
    if not refs:
        print("записей нет")
        return 0
    ref = refs[0]

    code, out, err = docker(
        "buildx", "history", "inspect", "--builder", BUILDER, "--format", "json", ref
    )
    if code != 0:
        print(f"history inspect: код {code}\n{mask_home(err or out)}")
        return 1
    record = json.loads(out)
    record["Context"] = mask_home(record.get("Context", ""))
    print("== history inspect --format json (последняя запись)")
    print(json.dumps(record, ensure_ascii=False, indent=2))

    code, out, err = docker("buildx", "history", "logs", "--builder", BUILDER, ref)
    # Журнал сборки buildx пишет в стандартный поток ошибок, а не в стандартный вывод.
    logs = err + out
    print(f"== history logs: код {code}, {len(logs.splitlines())} строк; последние 8:")
    print(mask_home("\n".join(logs.splitlines()[-8:])))

    code, out, err = docker("buildx", "history", "trace", "--builder", BUILDER, ref)
    print(f"== history trace: код {code}, {len(out.encode('utf-8'))} байт")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
