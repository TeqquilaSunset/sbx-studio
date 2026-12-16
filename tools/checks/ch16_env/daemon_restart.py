"""Перезапуск демона: сброс политики, init без ожидания и настоящая перезапуск.

Закрывает вопросы к операциям `policy.apply` и `settings.apply` (пакет 2.1):
сколько занимает `sbx policy reset --force` и `sbx daemon restart`, когда демон
готов отвечать, проходит ли `policy init` сразу после сброса и что сброс
затрагивает (локальные правила, настройки, запущенные песочницы).

Меняет состояние sbx: сбрасывает глобальную политику и тут же инициализирует
`deny-all`; локальные правила песочниц удаляются, запущенные песочницы
останавливаются. Запуск из корня рабочего дерева:

    uv run --no-project --python 3.12 python -u tools/checks/ch16_env/daemon_restart.py
"""

from __future__ import annotations

import json
import subprocess
import sys
import time

#: Итог одной команды: код выхода, stdout, stderr, длительность.
Result = tuple[int | None, str, str, float]


def run(args: list[str], timeout: float = 120.0) -> Result:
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


def show(title: str, result: Result, limit: int = 400) -> None:
    code, out, err, seconds = result
    print(f"--- {title}: exit={code} {seconds:.2f}s")
    for text in (out, err):
        text = text.strip()
        if text:
            print(text[:limit])


def policy_mode() -> str:
    """Режим глобальной политики по проверке `global-network-policy` в diagnose."""
    _, out, _, _ = run(["diagnose", "--json"])
    try:
        data = json.loads(out)
    except ValueError:
        return "unparsed"
    for check in data.get("checks", []):
        if check.get("id") == "global-network-policy":
            return f"{check.get('status')}: {check.get('message')}"
    return "no global-network-policy check"


def rule_count() -> int:
    _, out, _, _ = run(["policy", "ls", "--json"])
    try:
        return len(json.loads(out).get("rules", []))
    except ValueError:
        return -1


def sandboxes() -> list[tuple[str, str]]:
    _, out, _, _ = run(["ls", "--format", "json"])
    try:
        items = json.loads(out)
    except ValueError:
        return [("unparsed", "")]
    return [(str(item.get("name")), str(item.get("status"))) for item in items]


def telemetry_override() -> str:
    """Источник и значение `telemetry.disabled` (без прочих настроек)."""
    _, out, _, _ = run(["settings", "ls", "--json"])
    try:
        items = json.loads(out)
    except ValueError:
        return "unparsed"
    for item in items:
        if item.get("key") == "telemetry.disabled":
            return f"source={item.get('source')} value={item.get('value')}"
    return "absent"


def server_state() -> tuple[float, str]:
    """`version --json`: когда ответил и в каком состоянии демон."""
    started = time.monotonic()
    _, out, _, _ = run(["version", "--json"], timeout=20)
    try:
        state = str(json.loads(out).get("server", {}).get("state"))
    except ValueError:
        state = "unparsed"
    return time.monotonic() - started, state


def main() -> int:
    print("до:", policy_mode(), "| правил:", rule_count(), "| песочницы:", sandboxes())
    print("до: telemetry.disabled", telemetry_override())

    reset = run(["policy", "reset", "--force"])
    show("policy reset --force", reset)
    if reset[0] != 0:
        print("сброс не удался; останов")
        return 1
    seconds, state = server_state()
    print(f"version --json сразу после сброса: {seconds:.2f}s state={state}")

    init = run(["policy", "init", "deny-all"])
    show("policy init deny-all (сразу после сброса, без ожидания)", init)
    seconds, state = server_state()
    print(f"version --json после init: {seconds:.2f}s state={state}")
    print("после сброса и init:", policy_mode(), "| правил:", rule_count())
    print("после сброса: telemetry.disabled", telemetry_override())

    restart = run(["daemon", "restart"])
    show("daemon restart", restart)
    seconds, state = server_state()
    print(f"version --json сразу после restart: {seconds:.2f}s state={state}")
    print(
        "после restart:",
        policy_mode(),
        "| правил:",
        rule_count(),
        "| песочницы:",
        sandboxes(),
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
