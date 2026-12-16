"""Запуск профиля на настоящем sbx (пакет 2.4, T-2.4.5…7, 9, 11; сценарий F-01).

Ядро запускается в настоящем режиме (без --demo) с отдельным каталогом данных,
где уже есть стартовая библиотека с образом ``opencode`` (даёт проба
``tools/checks/pipeline``). Далее через API:

1. если шаблона образа нет — сборка образа (``POST /images/opencode/build``);
2. создаётся профиль с основной папкой на хосте, переменной окружения и
   клиентом ``none`` (браузер проба не открывает);
3. холодный запуск (``POST /profiles/{id}/launch``): песочницы ещё нет;
4. проверки снаружи и изнутри: состояние и монтирования по ``sbx ls``, правила
   сети, ответ сервера агента, связь ``/home/agent/ws``, переменные, пароль
   (сравнивается с хранимым профиля, в вывод не попадает), журналы операции
   не содержат значений;
5. тёплый запуск — песочница работает (вызов оболочки на работающем сервере);
6. запуск после остановки песочницы (``sbx stop``) — пароль и сервер заново;
7. порт сервера из профиля, отличный от порта образа: на работающей песочнице
   — быстрый сбой с пояснением, после остановки — порт задаётся, сервер
   отвечает по новому адресу;
8. очистка: профиль, песочница, добавленные шаблоны, ядро.

Запуск из корня рабочего дерева:

    uv run --project core python -u tools/checks/launch/run.py <каталог данных>

Помощники запуска ядра взяты из пробы конвейера. Значения пароля и биллеты в
вывод не попадают.
"""

from __future__ import annotations

import http.client as http_client
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "tools" / "checks" / "pipeline"))

import probe as pipeline_probe  # noqa: E402

IMAGE = "opencode"
PROFILE = "probe-launch"
SANDBOX = "sbxstudio-probe-launch"
TEMPLATE = f"docker.io/library/{IMAGE}:0.1.0"
SERVER_PORT = 4096
ALT_PORT = 4100
ALT_HOST_PORT = 14100
ENV_MARKER = "launch-probe-marker-7f3a"
NO_PROXY = "localhost,127.0.0.1,::1,gateway.docker.internal,0.0.0.0"
SHELL = ["env", "-u", "BASH_ENV", "bash", "-c"]
POLL_S = 0.2


def sbx(
    args: list[str], *, stdin: str | None = None, timeout: float = 180.0
) -> tuple[int, str, str, float]:
    started = time.monotonic()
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
            stdin=None if stdin is not None else subprocess.DEVNULL,
        )
        return done.returncode, done.stdout, done.stderr, time.monotonic() - started
    except subprocess.TimeoutExpired:
        return -1, "", "TIMEOUT", time.monotonic() - started


def show(title: str, result: tuple[int, str, str, float], limit: int = 300) -> None:
    code, out, err, seconds = result
    print(f"--- {title}: exit={code} {seconds:.2f}s")
    for text in (out, err):
        text = text.strip()
        if text:
            print("   " + text[:limit].replace("\n", "\n   "))


def inside(
    sandbox: str, *command: str, stdin: str | None = None, shell: bool = False
) -> tuple[int, str, str, float]:
    """Команда в песочнице от пользователя; ``shell`` — через оболочку без хука."""
    if shell:
        return sbx(["exec", sandbox, "--", *SHELL, " ".join(command)], stdin=stdin, timeout=60.0)
    return sbx(["exec", sandbox, "--", *command], stdin=stdin, timeout=60.0)


def http_status(port: int, path: str = "/") -> int | str:
    connection = http_client.HTTPConnection("127.0.0.1", port, timeout=3.0)
    try:
        connection.request("GET", path)
        response = connection.getresponse()
        response.read()
        return response.status
    except OSError as error:
        return type(error).__name__
    finally:
        connection.close()


def policy_rules() -> list[dict]:
    _, out, _, _ = sbx(["policy", "ls", "--json"])
    try:
        payload = json.loads(out)
    except ValueError:
        return []
    rules = payload.get("rules", []) if isinstance(payload, dict) else []
    return [rule for rule in rules if isinstance(rule, dict)]


def sandbox_rules(name: str) -> list[dict]:
    return [rule for rule in policy_rules() if rule.get("sandbox_id") == name]


def print_rules(name: str) -> int:
    rules = sandbox_rules(name)
    print(f"   правил песочницы: {len(rules)}")
    for rule in rules:
        print(
            f"     {rule.get('decision')} {rule.get('resources')} "
            f"editable={rule.get('editable')} via={rule.get('provenance', {}).get('created_via')}"
        )
    return len(rules)


def sandbox_record(name: str) -> dict | None:
    _, out, _, _ = sbx(["ls", "--format", "json"])
    try:
        items = json.loads(out)
    except ValueError:
        return None
    for item in items if isinstance(items, list) else []:
        if isinstance(item, dict) and item.get("name") == name:
            return item
    return None


def wait_operation(port: int, headers: dict[str, str], op_id: str) -> tuple[dict, list[str], float]:
    """Опрашивает операцию каждые 0,2 с до терминального статуса; журнал — в конце."""
    log_lines: list[str] = []
    log_from = 0
    started = time.monotonic()
    while time.monotonic() - started < 20 * 60:
        code, operation = pipeline_probe.api(port, headers, f"/operations/{op_id}")
        if code != 200 or not isinstance(operation, dict):
            raise RuntimeError(f"operation read failed: {code}")
        code, page = pipeline_probe.api(port, headers, f"/operations/{op_id}/log?from={log_from}")
        if code == 200 and isinstance(page, dict):
            lines = page.get("lines", [])
            for line in lines:
                log_lines.append(line.get("text", "") if isinstance(line, dict) else str(line))
            following = int(page.get("next", 0))
            if following:
                log_from = following
            elif lines and isinstance(lines[-1], dict):
                log_from = int(lines[-1].get("line", log_from - 1)) + 1
        if operation.get("status") in ("succeeded", "failed", "cancelled", "interrupted"):
            return operation, log_lines, time.monotonic() - started
        time.sleep(POLL_S)
    raise RuntimeError("launch operation did not finish in time")


def launch(port: int, headers: dict[str, str], title: str) -> tuple[dict | None, list[str], float]:
    code, operation = pipeline_probe.api(
        port, headers, f"/profiles/{PROFILE}/launch", method="POST"
    )
    print(f"=== {title}: POST launch -> {code}")
    if code != 202 or not isinstance(operation, dict):
        print("   ", json.dumps(operation, ensure_ascii=False)[:600])
        return None, [], 0.0
    final, lines, seconds = wait_operation(port, headers, str(operation.get("id")))
    print(
        f"   статус: {final.get('status')} за {seconds:.1f}s (заявлено: {final.get('finished_at', '')})"
    )
    error = final.get("error")
    if error:
        print("   ошибка:", json.dumps(error, ensure_ascii=False)[:800])
    for step in final.get("steps", []):
        detail = step.get("detail")
        print(
            f"     {step.get('id'):9} {step.get('status'):10} {json.dumps(detail, ensure_ascii=False) if detail else ''}"
        )
    return final, lines, seconds


def print_log(lines: list[str], limit: int = 40) -> None:
    print(f"   строк журнала: {len(lines)}")
    for line in lines[:limit]:
        print("     |", line[:200])


def own_log(lines: list[str]) -> list[str]:
    """Строки журнала операции без сырого вывода команд чтения (JSON списков)."""
    own: list[str] = []
    in_json = False
    for line in lines:
        stripped = line.strip()
        if stripped in ("[", "{") or in_json:
            in_json = not (stripped in ("]", "}"))
            continue
        own.append(line)
    return own


def build_image(port: int, headers: dict[str, str]) -> bool:
    """Собирает образ, если его шаблона нет в хранилище; True — шаблон на месте."""
    _, items = pipeline_probe.sbx_json(["template", "ls", "--format", "json"])
    references = {f"{item.get('repository')}:{item.get('tag')}" for item in items or []}
    if TEMPLATE in references:
        print("шаблон на месте:", TEMPLATE)
        return True
    started = time.monotonic()
    code, operation = pipeline_probe.api(port, headers, f"/images/{IMAGE}/build", method="POST")
    print(f"--- сборка образа: POST build -> {code}")
    if code != 202 or not isinstance(operation, dict):
        print("   ", json.dumps(operation, ensure_ascii=False)[:400])
        return False
    final, _ = pipeline_probe.wait_operation(port, headers, str(operation.get("id")))
    print(f"   статус: {final.get('status')} за {time.monotonic() - started:.1f}s")
    if final.get("error"):
        print("   ошибка:", json.dumps(final.get("error"), ensure_ascii=False)[:600])
    _, items = pipeline_probe.sbx_json(["template", "ls", "--format", "json"])
    references = {f"{item.get('repository')}:{item.get('tag')}" for item in items or []}
    return TEMPLATE in references


def verify_outside(title: str) -> None:
    print(f"-- {title}: проверки снаружи")
    record = sandbox_record(SANDBOX)
    if record is None:
        print("   песочницы нет в sbx ls")
        return
    print(f"   состояние: {record.get('status')} | агент: {record.get('agent')}")
    print("   mounts:", json.dumps(record.get("mounts"), ensure_ascii=False)[:400])
    print("   ports:", json.dumps(record.get("ports"), ensure_ascii=False)[:300])
    print_rules(SANDBOX)
    print(
        f"   сервер: / -> {http_status(SERVER_PORT)} | /session -> {http_status(SERVER_PORT, '/session')}"
    )
    print(f"   правил всего: {len(policy_rules())}")


def verify_inside() -> None:
    print("-- проверки изнутри песочницы")
    show("readlink /home/agent/ws", inside(SANDBOX, "readlink", "/home/agent/ws"), 200)
    show("cat /home/agent/ws/hello.txt", inside(SANDBOX, "cat", "/home/agent/ws/hello.txt"), 200)
    show("printenv LAUNCH_PROBE", inside(SANDBOX, "printenv", "LAUNCH_PROBE"), 200)
    show(
        "владелец журнала хука",
        inside(SANDBOX, "stat", "-c", "%U:%G %a %n", "/tmp/opencode-service.log"),
        200,
    )
    show("процессы сервера", inside(SANDBOX, "pgrep", "-a", "-u", "agent", "opencode"), 200)


def verify_secrets(lines: list[str], password: str | None) -> None:
    text = "\n".join(lines)
    print("-- значения в журнале операции")
    print(f"   маркер переменной окружения найден: {ENV_MARKER in text}")
    print(f"   пароль найден: {bool(password) and password in text}")
    print(f"   NO_PROXY напечатан дословно: {NO_PROXY in text}")
    hidden = [line for line in lines if "***" in line]
    print(f"   строк с сокрытием: {len(hidden)}")
    for line in hidden[:4]:
        print("     ", line[:160])


def verify_password(port: int, headers: dict[str, str]) -> str | None:
    """Пароль профиля из API и пароль сервера в песочнице — равенство, без значений."""
    code, stored = pipeline_probe.api(port, headers, f"/profiles/{PROFILE}/password")
    value = str(stored.get("value")) if code == 200 and isinstance(stored, dict) else None
    result = inside(SANDBOX, "opencode service get password", shell=True)
    shown = result[1].strip()
    print("-- пароль сервера")
    print(f"   API: {code}; источник: {stored.get('source') if isinstance(stored, dict) else None}")
    print(f"   service get password: exit={result[0]}, печатает значение: {bool(shown)}")
    print(f"   значения совпадают: {bool(value) and value == shown}")
    return value


def server_pid() -> str:
    code, out, _, _ = inside(SANDBOX, "pgrep", "-u", "agent", "-f", "[o]pencode serve")
    return out.strip() if code == 0 else f"exit={code}"


def update_profile(port: int, headers: dict[str, str], **changes: object) -> int:
    """Правка профиля: читает текущий, меняет заданные поля корня, кладёт назад."""
    code, view = pipeline_probe.api(port, headers, f"/profiles/{PROFILE}")
    if code != 200 or not isinstance(view, dict):
        return code
    body = dict(view["profile"])
    for key in ("createdAt", "updatedAt"):
        body.pop(key, None)
    body.update(changes)
    code, _ = pipeline_probe.api(port, headers, f"/profiles/{PROFILE}", method="PUT", body=body)
    return code


def main() -> int:
    if len(sys.argv) != 2:
        print("нужен каталог данных с библиотекой (даёт tools/checks/pipeline)")
        return 2
    data_dir = Path(sys.argv[1]).resolve()
    templates_before = set(pipeline_probe.template_tags())
    rules_before_all = len(policy_rules())
    print("шаблонов до:", len(templates_before), "| песочницы до:", pipeline_probe.sandbox_names())
    print("правил до:", rules_before_all)

    proc, port, headers = pipeline_probe.start_core(data_dir)
    print(f"ядро запущено на порту {port}")
    created_profile = False
    password: str | None = None
    project = Path(tempfile.mkdtemp(prefix="sbx-launch-"))
    (project / "hello.txt").write_text("launch probe\n", encoding="utf-8")
    try:
        if not build_image(port, headers):
            return 1
        code, view = pipeline_probe.api(
            port,
            headers,
            "/profiles",
            method="POST",
            body={
                "id": PROFILE,
                "title": "Проба запуска",
                "image": IMAGE,
                "sandbox": {
                    "name": SANDBOX,
                    "mode": "server",
                    "workspaces": {"primary": str(project)},
                    "env": {"LAUNCH_PROBE": ENV_MARKER},
                },
                "launch": {"openClient": "none", "workspaceLink": True},
            },
        )
        print(f"--- профиль: POST /profiles -> {code}")
        if code != 201:
            print("   ", json.dumps(view, ensure_ascii=False)[:400])
            return 1
        created_profile = True

        # 1. Холодный запуск: песочницы ещё нет.
        final, lines, seconds = launch(port, headers, "1. холодный запуск")
        print_log(own_log(lines))
        if final is None or final.get("status") != "succeeded":
            return 1
        verify_outside("холодный запуск")
        verify_inside()
        password = verify_password(port, headers)
        verify_secrets(lines, password)
        rules_after_cold = len(sandbox_rules(SANDBOX))
        print(f"   итог холодного запуска: {seconds:.1f}s")

        # 2. Тёплый запуск: песочница работает, сервер уже поднят.
        pid_before = server_pid()
        final, lines, seconds = launch(port, headers, "2. тёплый запуск (песочница работает)")
        print_log(own_log(lines), limit=14)
        print(f"   pid сервера до/после: {pid_before} / {server_pid()}")
        show("bash -lc true (порт образа, сервер работает)", sbx(["exec", SANDBOX, "--", "bash", "-lc", "true"]))
        print(f"   правил после тёплого: {len(sandbox_rules(SANDBOX))} (было {rules_after_cold})")
        print(f"   сервер: / -> {http_status(SERVER_PORT)}")
        verify_secrets(lines, password)
        show("хук автостарта", inside(SANDBOX, "cat", "/etc/sandbox-persistent.sh"), limit=1600)

        # 3. Запуск после остановки: сервера в песочнице нет.
        show("sbx stop", sbx(["stop", SANDBOX]), 200)
        print("   сервер после остановки:", http_status(SERVER_PORT))
        final, lines, seconds = launch(port, headers, "3. запуск после остановки песочницы")
        print_log(own_log(lines), limit=24)
        print(f"   статус: {final.get('status') if final else None}")
        print(
            f"   сервер: / -> {http_status(SERVER_PORT)} | /session -> {http_status(SERVER_PORT, '/session')}"
        )
        if final and final.get("status") == "succeeded":
            verify_password(port, headers)
            print(f"   правил: {len(sandbox_rules(SANDBOX))} (было {rules_after_cold})")

        # 4. Порт сервера из профиля, отличный от порта образа.
        print("=== 4. порт сервера из профиля")
        code = update_profile(
            port,
            headers,
            server={"port": ALT_PORT},
            sandbox={
                "name": SANDBOX,
                "mode": "server",
                "workspaces": {"primary": str(project)},
                "env": {"LAUNCH_PROBE": ENV_MARKER},
                "ports": [{"sandbox": ALT_PORT, "host": ALT_HOST_PORT}],
            },
        )
        print(f"--- правка профиля: PUT -> {code}")
        final, lines, seconds = launch(port, headers, "4a. новый порт на работающей песочнице")
        print_log(own_log(lines), limit=10)
        show("sbx stop", sbx(["stop", SANDBOX]), 200)
        final, lines, seconds = launch(port, headers, "4b. новый порт после остановки")
        print_log(own_log(lines), limit=24)
        print(f"   статус: {final.get('status') if final else None}")
        print(
            f"   снаружи: {ALT_HOST_PORT} -> {http_status(ALT_HOST_PORT)} | {SERVER_PORT} -> {http_status(SERVER_PORT)}"
        )
        record = sandbox_record(SANDBOX)
        print("   ports:", json.dumps(record.get("ports"), ensure_ascii=False) if record else None)
        show(
            "ответы внутри песочницы",
            inside(
                SANDBOX,
                f"curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1:{SERVER_PORT}/; echo; "
                f"curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1:{ALT_PORT}/; echo",
                shell=True,
            ),
            200,
        )
        show(
            "opencode service get port", inside(SANDBOX, "opencode", "service", "get", "port"), 200
        )
        # Хук автостарта проверяет порт 4096 образа: при другом порте сервера он
        # на каждом входе в оболочку вызывает `opencode service start`.
        print("=== 4c. оболочка входа при порте сервера, отличном от порта образа")
        for attempt in range(3):
            show(f"bash -lc true №{attempt + 1}", sbx(["exec", SANDBOX, "--", "bash", "-lc", "true"]))
        show("opencode service start (сервер работает)", inside(SANDBOX, "opencode service start", shell=True))
        print(f"   сервер после: {ALT_HOST_PORT} -> {http_status(ALT_HOST_PORT)}")
    finally:
        if created_profile:
            code, _ = pipeline_probe.api(port, headers, f"/profiles/{PROFILE}", method="DELETE")
            print(f"--- удаление профиля: {code}")
        show(f"rm --force {SANDBOX}", sbx(["rm", "--force", SANDBOX]), 200)
        for reference in sorted(set(pipeline_probe.template_tags()) - templates_before):
            show(f"template rm {reference}", sbx(["template", "rm", "--force", reference]), 200)
        pipeline_probe.stop_core(proc, data_dir)
        print("ядро остановлено")
        for item in sorted(project.iterdir()):
            item.unlink()
        project.rmdir()
        print(
            "шаблонов после:", len(pipeline_probe.template_tags()), "| было:", len(templates_before)
        )
        print("песочницы после:", pipeline_probe.sandbox_names())
        print("правил после:", len(policy_rules()), "| было:", rules_before_all)
        for rule in sandbox_rules(SANDBOX):
            print(
                "   осталось правило пробной песочницы:",
                rule.get("decision"),
                rule.get("resources"),
            )
    return 0


if __name__ == "__main__":
    sys.exit(main())
