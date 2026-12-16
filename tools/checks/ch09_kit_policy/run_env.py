"""CH-09, дополнение: исключение прокси переменной при создании песочницы.

Гипотеза: если передать ``NO_PROXY``/``no_proxy`` с адресом привязки сервера
(``0.0.0.0``) при создании, хук автостарта в образе поднимает сервер при первом
вызове оболочки без двухминутного ожидания (подводный камень 6) — приложению
не нужен отдельный «кик».

Запуск из корня репозитория:

    uv run --project core python -u tools/checks/ch09_kit_policy/run_env.py <каталог кита>
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time

BUILDER = "sbx-studio"
SANDBOX = "sbxstudio-probe-ch09-env"
NO_PROXY = "localhost,127.0.0.1,::1,gateway.docker.internal,0.0.0.0"
PROBE = "curl -s -o /dev/null -m 20 -w '%{http_code}' http://127.0.0.1:4096/"


def sbx(args: list[str], *, timeout: float = 120.0) -> tuple[int | None, str, str, float]:
    started = time.monotonic()
    env = dict(os.environ)
    env["BUILDX_BUILDER"] = BUILDER
    try:
        done = subprocess.run(
            ["sbx", *args],
            capture_output=True,
            check=False,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            stdin=subprocess.DEVNULL,
            env=env,
        )
        return done.returncode, done.stdout, done.stderr, time.monotonic() - started
    except subprocess.TimeoutExpired:
        return None, "", "TIMEOUT", time.monotonic() - started


def show(title: str, result: tuple[int | None, str, str, float], limit: int = 400) -> None:
    code, out, err, seconds = result
    print(f"--- {title}: exit={code} {seconds:.2f}s")
    for text in (out, err):
        text = text.strip()
        if text:
            print(text[:limit])


def templates() -> set[str]:
    _, out, _, _ = sbx(["template", "ls", "--format", "json"])
    try:
        items = json.loads(out)
    except ValueError:
        return set()
    return {f"{item.get('repository')}:{item.get('tag')}" for item in items}


def main() -> int:
    if len(sys.argv) != 2:
        print("нужен каталог кита")
        return 2
    kit_dir = os.path.abspath(sys.argv[1])
    base = templates()
    try:
        show(
            "create from kit with NO_PROXY",
            sbx(
                [
                    "create",
                    "--name",
                    SANDBOX,
                    "-e",
                    f"NO_PROXY={NO_PROXY}",
                    "-e",
                    f"no_proxy={NO_PROXY}",
                    kit_dir,
                ],
                timeout=300,
            ),
            limit=300,
        )
        show("printenv", sbx(["exec", SANDBOX, "--", "printenv", "NO_PROXY"]))
        show("printenv no_proxy", sbx(["exec", SANDBOX, "--", "printenv", "no_proxy"]))
        # Первый вызов оболочки: хук автостарта должен поднять сервер быстро.
        show(
            "первый bash -lc",
            sbx(["exec", SANDBOX, "--", "bash", "-lc", PROBE], timeout=60),
            limit=200,
        )
        show("второй bash -lc", sbx(["exec", SANDBOX, "--", "bash", "-lc", PROBE]))
        show(
            "service status",
            sbx(["exec", SANDBOX, "--", "bash", "-lc", "opencode service status"]),
            limit=300,
        )
        show(
            "policy log",
            sbx(["policy", "log", "--json", "--limit", "20"]),
            limit=500,
        )
    finally:
        show(f"rm --force {SANDBOX}", sbx(["rm", "--force", SANDBOX]), limit=160)
        for reference in sorted(templates() - base):
            show(
                f"template rm {reference}", sbx(["template", "rm", "--force", reference]), limit=160
            )
        print("шаблонов после:", len(templates()), "| было:", len(base))
    return 0


if __name__ == "__main__":
    sys.exit(main())
