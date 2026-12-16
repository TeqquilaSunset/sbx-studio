"""Журнал политики после перезапуска демона (пункт 7 справки 7.7, CH-16).

Снимает `sbx policy log`, создаёт запись отсечённого обращения из песочницы,
снимает снова, перезапускает демона (`sbx daemon restart`) и снимает третий
раз: сохраняются ли записи. Дополнительно фиксирует, каким ответом заканчивается
запрещённое обращение и через сколько.

Меняет состояние sbx: перезапускает демон (запущенные песочницы останавливаются,
журнал политики очищается). Песочница — аргумент скрипта; после пробы она
останавливается. Запуск из корня рабочего дерева:

    uv run --no-project --python 3.12 python -u tools/checks/ch16_env/policy_log_restart.py <песочница>
"""

from __future__ import annotations

import json
import subprocess
import sys
import time

#: Итог одной команды: код выхода, stdout, stderr, длительность.
Result = tuple[int | None, str, str, float]

TARGET = "https://example.com"

#: Способы обратиться к запрещённому хосту — до первой записи в журнале.
ATTEMPTS: list[list[str]] = [
    ["curl", "-sS", "-m", "10", "-o", "/dev/null", "-w", "http=%{http_code}", TARGET],
    ["wget", "-q", "-T", "10", "-O", "/dev/null", TARGET],
    [
        "python3",
        "-c",
        f"import urllib.request;print(urllib.request.urlopen('{TARGET}',timeout=10).status)",
    ],
]


def run(args: list[str], timeout: float = 90.0) -> Result:
    started = time.monotonic()
    try:
        done = subprocess.run(
            ["sbx", *args],
            check=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            stdin=subprocess.DEVNULL,
        )
        return done.returncode, done.stdout, done.stderr, time.monotonic() - started
    except subprocess.TimeoutExpired:
        return None, "", "TIMEOUT", time.monotonic() - started


def snapshot(title: str) -> tuple[int, int]:
    """Число записей в журнале политики; первые отсечённые — построчно."""
    code, out, err, seconds = run(["policy", "log", "--json", "--limit", "50"])
    try:
        data = json.loads(out)
    except ValueError:
        print(title, "не разобран", out[:300], err[:300])
        return -1, -1
    allowed = data.get("allowed", [])
    blocked = data.get("blocked", [])
    print(
        f"{title}: exit={code} {seconds:.2f}s allowed={len(allowed)} blocked={len(blocked)}"
    )
    for item in blocked[:6]:
        print(
            "   blocked:",
            {key: item.get(key) for key in ("sandbox_id", "host", "count", "reason")},
        )
    return len(allowed), len(blocked)


def state_of(name: str) -> str:
    _, out, _, _ = run(["ls", "--format", "json"])
    try:
        for item in json.loads(out):
            if item.get("name") == name:
                return str(item.get("status"))
    except ValueError:
        pass
    return "unknown"


def main() -> int:
    if len(sys.argv) != 2:
        print("нужно имя песочницы: policy_log_restart.py <песочница>")
        return 2
    name = sys.argv[1]
    print("состояние до:", state_of(name))
    before = snapshot("A. до")

    for attempt in ATTEMPTS:
        code, out, err, seconds = run(["exec", name, "--", *attempt], timeout=60)
        print(f"--- {attempt[0]}: exit={code} {seconds:.2f}s")
        for text in (out, err):
            text = text.strip()
            if text:
                print("   ", text[:300].replace("\n", "\n    "))
        _, blocked = snapshot("   журнал после попытки")
        if blocked > before[1]:
            print("   запись появилась; остальные способы не пробуются")
            break
    else:
        print("запись не появилась — проба не состоялась")

    middle = snapshot("B. до перезапуска")
    restart = run(["daemon", "restart"])
    print(f"--- daemon restart: exit={restart[0]} {restart[3]:.2f}s")
    after = snapshot("C. после перезапуска")
    print(
        "записи пережили перезапуск:",
        after == middle,
        "| счётчики:",
        before,
        middle,
        after,
    )
    print("состояние после:", state_of(name))

    stop = run(["stop", name])
    print(f"--- stop {name}: exit={stop[0]} {stop[3]:.2f}s; состояние:", state_of(name))
    return 0


if __name__ == "__main__":
    sys.exit(main())
