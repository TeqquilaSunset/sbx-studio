"""Сервер агента OpenCode в песочнице: адрес, порт, пароль (сценарий F-01, шаги 5-10).

Вопросы:
1. как задать пароль сервера, не передавая значение в аргументах командной
   строки (NFR-SEC-07), и в какой момент — до первого запуска сервера;
2. защищает ли пароль API при обращении с хоста через опубликованный порт;
3. управляют ли ``opencode service stop|restart`` сервером, поднятым хуком
   автостарта образа, и как его перезапустить.

Запуск из корня репозитория (меняет состояние sbx: создаёт и удаляет пробную
песочницу и шаблоны):

    uv run --no-project --python 3.12 python -u tools/checks/f01_server/run.py <каталог кита>

Значение пароля в вывод не попадает.
"""

from __future__ import annotations

import base64
import http.client as http_client
import json
import os
import secrets
import subprocess
import sys
import time

BUILDER = "sbx-studio"
SANDBOX = "sbxstudio-probe-f01"
HOST_PORT = 14196
NO_PROXY = "localhost,127.0.0.1,::1,gateway.docker.internal,0.0.0.0"
#: Сценарий в аргументе читает пароль первой строкой стандартного ввода.
READER = 'IFS= read -r SBX_PW; opencode service set password "$SBX_PW"; unset SBX_PW'
SHELL = ["exec", SANDBOX, "--", "env", "-u", "BASH_ENV", "bash"]


def sbx(
    args: list[str],
    *,
    timeout: float = 120.0,
    stdin: bytes | None = None,
) -> tuple[int | None, str, str, float]:
    """Одна команда sbx: код выхода, stdout, stderr, длительность."""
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
            input=stdin.decode("utf-8") if stdin is not None else None,
            stdin=None if stdin is not None else subprocess.DEVNULL,
            env=env,
        )
        return done.returncode, done.stdout, done.stderr, time.monotonic() - started
    except subprocess.TimeoutExpired:
        return None, "", "TIMEOUT", time.monotonic() - started


def show(
    title: str, result: tuple[int | None, str, str, float], secret: str = "", limit: int = 600
) -> None:
    code, out, err, seconds = result
    print(f"--- {title}: exit={code} {seconds:.2f}s")
    for text in (out, err):
        text = text.strip()
        if secret:
            text = text.replace(secret, "<пароль>")
        if text:
            print(text[:limit])


def probe_http(
    method: str, path: str, *, basic: str | None = None, timeout: float = 5.0
) -> int | str:
    """Запрос к серверу на хосте без системного прокси; `basic` — «user:password»."""
    connection = http_client.HTTPConnection("127.0.0.1", HOST_PORT, timeout=timeout)
    headers = {}
    if basic:
        headers["Authorization"] = "Basic " + base64.b64encode(basic.encode()).decode()
    try:
        connection.request(method, path, headers=headers)
        response = connection.getresponse()
        response.read()
        return response.status
    except OSError as error:
        return type(error).__name__
    finally:
        connection.close()


def wait_ready(timeout: float = 60.0) -> float | None:
    """Ждёт ответа сервера; возвращает время готовности или None."""
    started = time.monotonic()
    while time.monotonic() - started < timeout:
        if probe_http("GET", "/") == 200:
            return time.monotonic() - started
        time.sleep(0.25)
    return None


def wait_closed(timeout: float = 30.0) -> float | None:
    """Ждёт, пока сервер перестанет отвечать; возвращает время или None."""
    started = time.monotonic()
    while time.monotonic() - started < timeout:
        if probe_http("GET", "/") != 200:
            return time.monotonic() - started
        time.sleep(0.25)
    return None


def protection(password: str) -> None:
    """Защита API: без пароля ожидается 401, с верным — 200 (Basic auth)."""
    for path in ("/", "/session", "/config"):
        print(
            f"{path}: без пароля {probe_http('GET', path)}; верный «:пароль» "
            f"{probe_http('GET', path, basic=':' + password)}; верный «opencode:пароль» "
            f"{probe_http('GET', path, basic='opencode:' + password)}; неверный "
            f"{probe_http('GET', path, basic=':wrong-password')}"
        )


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
    password = secrets.token_urlsafe(24)
    try:
        show(
            "create (NO_PROXY, опубликованный порт)",
            sbx(
                [
                    "create",
                    "--name",
                    SANDBOX,
                    "-e",
                    f"NO_PROXY={NO_PROXY}",
                    "-e",
                    f"no_proxy={NO_PROXY}",
                    "-p",
                    f"127.0.0.1:{HOST_PORT}:4096",
                    kit_dir,
                ],
                timeout=300,
            ),
            limit=300,
        )
        print("сервер до кика (порт опубликован, сервера нет):", probe_http("GET", "/"))

        # 1. Пароль — до первого запуска сервера; значение только стандартным вводом.
        show(
            "service set password (до первого запуска, stdin)",
            sbx([*SHELL, "-c", READER], stdin=(password + "\n").encode()),
            secret=password,
            limit=400,
        )
        show(
            "service.json (пароль скрыт) и права",
            sbx(
                [
                    *SHELL,
                    "-c",
                    'sed -E \'s/("password": ")[^"]*/\\1<пароль>/\' '
                    "/home/agent/.config/opencode/service.json; "
                    "stat -c '%a %U' /home/agent/.config/opencode/service.json",
                ]
            ),
            secret=password,
            limit=400,
        )

        # 2. Кик: хук поднимает сервер уже с паролем.
        started = time.monotonic()
        show("kick bash -lc true", sbx(["exec", SANDBOX, "--", "bash", "-lc", "true"]), limit=200)
        ready = wait_ready()
        print(
            f"сервер ответил через {ready:.2f} с после кика"
            if ready
            else "сервер не ответил за 60 с"
        )
        protection(password)

        # Защита изнутри песочницы на её собственный адрес (не loopback): так
        # видно, доверяет ли сервер локальным клиентам публикации порта.
        inner = (
            "IP=$(hostname -i | awk '{print $1}'); echo \"ip=$IP\"; "
            "for path in /session /config; do "
            "printf '%s own-ip: %s\\n' \"$path\" \"$(curl --noproxy '*' -s -o /dev/null -m 10 "
            '-w \'%{http_code}\' "http://$IP:4096$path")"; '
            "printf '%s own-ip+verный: %s\\n' \"$path\" \"$(curl --noproxy '*' -s -o /dev/null "
            '-m 10 -u ":$SBX_PW" -w \'%{http_code}\' "http://$IP:4096$path")"; '
            "printf '%s loopback: %s\\n' \"$path\" \"$(curl --noproxy '*' -s -o /dev/null -m 10 "
            '-w \'%{http_code}\' "http://127.0.0.1:4096$path")"; done'
        )
        show(
            "защита изнутри песочницы",
            sbx([*SHELL, "-c", "IFS= read -r SBX_PW; " + inner], stdin=(password + "\n").encode()),
            secret=password,
            limit=600,
        )
        show(
            "service status",
            sbx(["exec", SANDBOX, "--", "opencode", "service", "status"]),
            limit=300,
        )
        show("service stop", sbx(["exec", SANDBOX, "--", "opencode", "service", "stop"]), limit=300)
        closed = wait_closed()
        print(
            f"service stop: порт закрылся через {closed:.2f} с"
            if closed
            else "service stop: сервер продолжает отвечать 30 с"
        )
        if closed is None:
            show(
                "процессы opencode в песочнице",
                sbx([*SHELL, "-c", "ps -eo pid,ppid,user,args | grep -i [o]pencode | cut -c1-160"]),
                limit=600,
            )
            show(
                "pkill -f 'opencode serve'",
                sbx(
                    [*SHELL, "-c", "pkill -f 'opencode serve'; sleep 1; pgrep -af opencode || true"]
                ),
                limit=400,
            )
            closed = wait_closed()
            print(
                f"pkill: порт закрылся через {closed:.2f} с"
                if closed
                else "pkill: сервер продолжает отвечать 30 с"
            )
        if closed is not None:
            show("kick again", sbx(["exec", SANDBOX, "--", "bash", "-lc", "true"]), limit=200)
            ready = wait_ready()
            print(
                f"повторный кик: сервер ответил через {ready:.2f} с"
                if ready
                else "повторный кик: сервер не ответил за 60 с"
            )
            protection(password)

        # 4. Смена пароля на работающей песочнице: задать и перезапустить.
        new_password = secrets.token_urlsafe(24)
        show(
            "смена пароля (stdin) + service restart",
            sbx(
                [*SHELL, "-c", READER + "; opencode service restart"],
                stdin=(new_password + "\n").encode(),
            ),
            secret=password,
            limit=400,
        )
        time.sleep(1.0)
        protection(new_password)
        show(
            "service get password (значение скрыто)",
            sbx(["exec", SANDBOX, "--", "opencode", "service", "get", "password"]),
            secret=new_password,
            limit=300,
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
