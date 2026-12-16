"""CH-09: сетевая политика и запуск сервера декларативным китом (4.5.5).

Вопрос: получает ли песочница правила сети из кита и запускается ли сервер
агента без отдельного шага приложения.

Опыт на настоящем ``sbx``:
1. песочница из каталога кита (``sbx create --name ИМЯ <каталог>``) — какие
   правила сети у неё есть и откуда они пришли;
2. песочница из шаблона, снятого с неё (``sbx template save`` → ``sbx create
   --template … --pull never``) — переехали ли правила;
3. запуск сервера агента: первый вызов оболочки внутри песочницы поднимает
   сервис хуком ``/etc/sandbox-persistent.sh`` — приложение лишь «будит» его.

Запуск из корня репозитория (нужен собранный каталог кита):

    uv run --project core python tools/checks/ch09_kit_policy/run.py <каталог кита>

Меняет состояние sbx: создаёт и удаляет пробные песочницы и шаблон. Личные
данные в вывод не попадают.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time

BUILDER = "sbx-studio"
KIT_SANDBOX = "sbxstudio-probe-ch09-kit"
TEMPLATE_SANDBOX = "sbxstudio-probe-ch09-tpl"
TAG = "sbxstudio-probe-ch09:1"


def sbx(
    args: list[str], *, timeout: float = 300.0, stdin: bytes | None = None
) -> tuple[int | None, str, str, float]:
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
            input=stdin,
            env=env,
        )
        return done.returncode, done.stdout, done.stderr, time.monotonic() - started
    except subprocess.TimeoutExpired:
        return None, "", "TIMEOUT", time.monotonic() - started


def show(title: str, result: tuple[int | None, str, str, float], limit: int = 500) -> None:
    code, out, err, seconds = result
    print(f"--- {title}: exit={code} {seconds:.2f}s")
    for text in (out, err):
        text = text.strip()
        if text:
            print(text[:limit])


def sandbox_rules(name: str) -> list[dict]:
    _, out, _, _ = sbx(["policy", "ls", "--json"])
    try:
        rules = json.loads(out)["rules"]
    except ValueError:
        return []
    return [
        {
            "decision": rule.get("decision"),
            "resources": rule.get("resources"),
            "scope": rule.get("scope"),
            "origin": rule.get("origin"),
            "editable": rule.get("editable"),
            "created_via": (rule.get("provenance") or {}).get("created_via"),
        }
        for rule in rules
        if rule.get("sandbox_id") == name and rule.get("resource_type") == "network"
    ]


def templates() -> set[str]:
    _, out, _, _ = sbx(["template", "ls", "--format", "json"])
    try:
        items = json.loads(out)
    except ValueError:
        return set()
    return {f"{item.get('repository')}:{item.get('tag')}" for item in items}


def server_probe(name: str) -> str:
    """Первый вызов оболочки будит хук автостарта; второй — проверяет ответ сервера."""
    script = "curl -s -o /dev/null -m 20 -w '%{http_code}' http://127.0.0.1:4096/\n"
    first = sbx(["exec", name, "--", "bash", "-lc", script], timeout=90)
    show(f"{name}: первый вызов (кик)", first, limit=200)
    time.sleep(1.0)
    second = sbx(["exec", name, "--", "bash", "-lc", script], timeout=60)
    show(f"{name}: второй вызов", second, limit=200)
    return second[1].strip()


def main() -> int:
    if len(sys.argv) != 2:
        print("нужен каталог кита")
        return 2
    kit_dir = os.path.abspath(sys.argv[1])
    base_templates = templates()
    print("шаблонов до:", len(base_templates))

    print("\n== 1. песочница из каталога кита")
    show("create from kit", sbx(["create", "--name", KIT_SANDBOX, kit_dir]), limit=800)
    show("inspect", sbx(["inspect", KIT_SANDBOX, "--format", "json"]), limit=600)
    rules = sandbox_rules(KIT_SANDBOX)
    print(f"правил сети песочницы из кита: {len(rules)}")
    for rule in rules:
        print("   ", json.dumps(rule, ensure_ascii=False))

    print("\n== 2. песочница из шаблона, снятого с неё")
    show("stop", sbx(["stop", KIT_SANDBOX]))
    show("template save", sbx(["template", "save", KIT_SANDBOX, TAG]), limit=300)
    show(
        "create from template",
        sbx(
            [
                "create",
                "--name",
                TEMPLATE_SANDBOX,
                "--template",
                f"docker.io/library/{TAG}",
                "--pull",
                "never",
                "shell",
            ]
        ),
        limit=500,
    )
    tpl_rules = sandbox_rules(TEMPLATE_SANDBOX)
    print(f"правил сети песочницы из шаблона: {len(tpl_rules)}")
    for rule in tpl_rules:
        print("   ", json.dumps(rule, ensure_ascii=False))

    print("\n== 3. запуск сервера агента хуком")
    status = server_probe(TEMPLATE_SANDBOX)

    print("\n== очистка")
    for name in (TEMPLATE_SANDBOX, KIT_SANDBOX):
        show(f"rm --force {name}", sbx(["rm", "--force", name]), limit=200)
    added = sorted(templates() - base_templates)
    print("новые шаблоны:", added)
    for reference in added:
        show(f"template rm {reference}", sbx(["template", "rm", "--force", reference]), limit=160)
    print("шаблонов после:", len(templates()), "| было:", len(base_templates))
    print("итог: код ответа сервера после кика:", status)
    return 0


if __name__ == "__main__":
    sys.exit(main())
