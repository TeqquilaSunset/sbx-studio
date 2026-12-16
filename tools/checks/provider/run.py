"""Смена провайдера у работающей песочницы (FR-PRV-04, T-2.7.13): проба на настоящем sbx.

Ядро запускается в настоящем режиме с отдельным каталогом данных со стартовой
библиотекой (даёт проба ``tools/checks/pipeline``); запуском профиля поднимается
песочница с сервером агента. Далее:

1. что у агента без провайдера: файл ``~/.config/opencode/opencode.json``,
   API сервера под ``/api`` — без пароля 401, с паролем профиля — список
   провайдеров; ``opencode models``;
2. запись конфигурации тестового провайдера в файл от пользователя (``tee``
   со стандартным вводом, без оболочки) — видит ли её работающий сервер без
   перезапуска и CLI;
3. перезапуск сервера завершением процесса и вызовом оболочки входа — время и
   результат; видит ли сервер провайдера после перезапуска;
4. ключ области песочницы, записанный после создания песочницы: появляется ли
   переменная в новых сеансах, после остановки и запуска песочницы, в окружении
   перезапущенного сервера;
5. очистка: ключ, профиль, песочница, добавленные шаблоны, ядро.

Запуск из корня репозитория:

    uv run --project core python -u tools/checks/provider/run.py <каталог данных>

Значение ключа в вывод не попадает; хост провайдера вымышленный.
"""

from __future__ import annotations

import base64
import http.client as http_client
import json
import secrets
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "tools" / "checks" / "launch"))

import run as launch_probe  # noqa: E402

pipeline_probe = launch_probe.pipeline_probe
api = pipeline_probe.api
inside = launch_probe.inside
show = launch_probe.show
sbx = launch_probe.sbx

PROFILE = "probe-provider"
SANDBOX = "sbxstudio-probe-provider"
HOST_PORT = 14201
ENV_KEY = "SBXSTUDIO_PROBE_PROVIDER_KEY"
HOST = "probe-provider.sbx-studio.invalid"
MARK = "sbxstudio-probe-provider-" + secrets.token_hex(8)
CONFIG_PATH = "/home/agent/.config/opencode/opencode.json"
#: Та же форма, что собирает рендер из описания провайдера (10.8).
CONFIG = (
    json.dumps(
        {
            "provider": {
                "sbx-probe": {
                    "name": "sbx-studio Probe",
                    "npm": "@ai-sdk/openai-compatible",
                    "options": {
                        "baseURL": "http://127.0.0.1:4099/v1",
                        "apiKey": "{env:" + ENV_KEY + "}",
                    },
                    "models": {"probe-model": {"limit": {"context": 8192, "output": 2048}}},
                }
            },
            "model": "sbx-probe/probe-model",
        },
        indent=2,
    )
    + "\n"
)
MODELS_COMMAND = (
    "timeout 30 opencode models 2>&1 | grep -c . ; "
    "timeout 30 opencode models 2>&1 | grep -i 'sbx-probe' | head -5"
)


def request(
    path: str, *, timeout: float = 4.0, accept: str = "", method: str = "GET"
) -> tuple[int | str, str]:
    connection = http_client.HTTPConnection("127.0.0.1", HOST_PORT, timeout=timeout)
    try:
        connection.request(method, path, headers={"Accept": accept} if accept else {})
        response = connection.getresponse()
        return response.status, response.read().decode("utf-8", errors="replace")
    except OSError as error:
        return type(error).__name__, ""
    finally:
        connection.close()


#: Способы передать пароль серверу агента — какой из них открывает API, выясняет проба.
SCHEMES = ("basic-user", "basic-opencode", "bearer", "header")
SCHEME: list[str] = [SCHEMES[0]]


def authorized(path: str, password: str, scheme: str = SCHEMES[0]) -> tuple[int | str, str]:
    """Запрос к API сервера агента с паролем профиля по одной из схем авторизации."""
    headers = {"Accept": "application/json"}
    if scheme == "basic-user":
        token = base64.b64encode(f":{password}".encode()).decode()
        headers["Authorization"] = f"Basic {token}"
    elif scheme == "basic-opencode":
        token = base64.b64encode(f"opencode:{password}".encode()).decode()
        headers["Authorization"] = f"Basic {token}"
    elif scheme == "bearer":
        headers["Authorization"] = f"Bearer {password}"
    elif scheme == "header":
        headers["x-opencode-password"] = password
    connection = http_client.HTTPConnection("127.0.0.1", HOST_PORT, timeout=6.0)
    try:
        connection.request("GET", path, headers=headers)
        response = connection.getresponse()
        return response.status, response.read().decode("utf-8", errors="replace")
    except OSError as error:
        return type(error).__name__, ""
    finally:
        connection.close()


def find_scheme(password: str) -> str:
    """Какая схема авторизации открывает API сервера; печатаются все попытки."""
    for scheme in SCHEMES:
        status, body = authorized("/api/provider", password, scheme)
        print(f"   авторизация {scheme}: -> {status} {body[:160].replace(chr(10), ' ')}")
        if status == 200:
            return scheme
    return SCHEMES[0]


def provider_ids(password: str) -> list[str]:
    status, body = authorized("/api/provider", password, SCHEME[0])
    try:
        payload = json.loads(body)
    except ValueError:
        return []
    items = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(items, list):
        return []
    return [
        str(item.get("id") or item.get("providerID") or item.get("name") or "?")
        if isinstance(item, dict)
        else str(item)
        for item in items
    ]


def wait_provider(password: str, wanted: str, timeout: float) -> float | None:
    """Ждёт, пока провайдер появится в списке сервера; None — не появился."""
    started = time.monotonic()
    while time.monotonic() - started < timeout:
        if wanted in provider_ids(password):
            return time.monotonic() - started
        time.sleep(0.5)
    return None


def providers_of(title: str, password: str) -> None:
    """Провайдеры, которые видит работающий сервер: список data ответа /api/provider."""
    status, body = authorized("/api/provider", password, SCHEME[0])
    try:
        payload = json.loads(body)
    except ValueError:
        payload = None
    items = payload.get("data") if isinstance(payload, dict) else None
    if isinstance(items, list):
        identifiers = [
            str(item.get("id") or item.get("providerID") or item.get("name") or "?")
            if isinstance(item, dict)
            else str(item)
            for item in items
        ]
        print(
            f"   {title}: GET /api/provider с паролем -> {status}; провайдеров {len(identifiers)}: "
            f"{identifiers[:10]}; sbx-probe: {'sbx-probe' in identifiers}"
        )
    else:
        print(f"   {title}: GET /api/provider с паролем -> {status} {body[:200]}")


def kind_of(body: str) -> str:
    stripped = body.lstrip()
    if stripped.startswith(("{", "[")):
        return "JSON"
    if "<!doctype" in stripped[:60].lower() or stripped.startswith("<html"):
        return "HTML"
    return "пусто" if not stripped else stripped[:40].replace("\n", " ")


def api_survey(title: str, paths: tuple[str, ...], methods: tuple[str, ...]) -> None:
    """Как сервер отвечает на типовые пути API: с Accept: application/json."""
    for method in methods:
        for path in paths:
            status, body = request(path, accept="application/json", method=method)
            kind = kind_of(body)
            shown = body[:700].replace("\n", " ") if kind == "JSON" else ""
            print(f"   {title}: {method} {path} -> {status} {kind} {shown}")


def models_in_cli(title: str) -> None:
    show(
        f"opencode models — {title}: всего строк; строки с провайдером пробы",
        inside(SANDBOX, "env", "-u", "BASH_ENV", "bash", "-c", MODELS_COMMAND),
        limit=500,
    )


def wait_server(ready: bool, timeout: float) -> float | None:
    started = time.monotonic()
    while time.monotonic() - started < timeout:
        status = request("/", timeout=1.0, accept="application/json")[0]
        if ready and status == 200:
            return time.monotonic() - started
        if not ready and status != 200:
            return time.monotonic() - started
        time.sleep(0.25)
    return None


def restart_server() -> None:
    print("   -- перезапуск сервера завершением процесса")
    show("pgrep", inside(SANDBOX, "pgrep", "-a", "-u", "agent", "-f", "[o]pencode serve"))
    show("pkill", inside(SANDBOX, "pkill", "-u", "agent", "-f", "[o]pencode serve"))
    closed = wait_server(ready=False, timeout=30.0)
    print(f"   порт закрылся: {f'{closed:.2f} с' if closed is not None else 'нет за 30 с'}")
    started = time.monotonic()
    show("кик", sbx(["exec", SANDBOX, "--", "bash", "-lc", "true"]))
    answered = wait_server(ready=True, timeout=60.0)
    print(
        "   сервер ответил после кика: "
        + (f"{time.monotonic() - started:.2f} с" if answered is not None else "нет за 60 с")
    )
    show("процесс", inside(SANDBOX, "pgrep", "-a", "-u", "agent", "-f", "[o]pencode serve"))


def env_in_server(name: str) -> None:
    """Есть ли переменная в окружении процесса сервера (нужна оболочка без хука)."""
    result = inside(
        SANDBOX,
        "env",
        "-u",
        "BASH_ENV",
        "bash",
        "-c",
        f"pid=$(pgrep -u agent -f '[o]pencode serve' | head -1); "
        f"tr '\\0' '\\n' < /proc/$pid/environ | grep -c '^{name}=' || true",
    )
    print(
        f"   переменная {name} в окружении сервера: строк {result[1].strip() or '0'} "
        f"(exit={result[0]})"
    )


def env_in_session(stage: str, placeholder: str) -> None:
    result = inside(SANDBOX, "printenv", ENV_KEY)
    shown = result[1].strip()
    print(
        f"   printenv {ENV_KEY} — {stage}: exit={result[0]}, "
        f"равно заглушке: {bool(shown) and shown == placeholder}, равно значению: {shown == MARK}"
    )


def main() -> int:
    if len(sys.argv) != 2:
        print("нужен каталог данных с библиотекой (даёт tools/checks/pipeline)")
        return 2
    data_dir = Path(sys.argv[1]).resolve()
    templates_before = set(pipeline_probe.template_tags())
    proc, port, headers = pipeline_probe.start_core(data_dir)
    print(f"ядро запущено на порту {port}")
    created_profile = False
    placeholder = ""
    try:
        if not launch_probe.build_image(port, headers):
            return 1
        code, view = api(
            port,
            headers,
            "/profiles",
            method="POST",
            body={
                "id": PROFILE,
                "title": "Проба провайдера",
                "image": launch_probe.IMAGE,
                "sandbox": {
                    "name": SANDBOX,
                    "mode": "server",
                    "ports": [{"sandbox": 4096, "host": HOST_PORT}],
                },
                "launch": {"openClient": "none", "workspaceLink": False},
            },
        )
        print(f"--- профиль: POST /profiles -> {code}")
        if code != 201:
            print("   ", json.dumps(view, ensure_ascii=False)[:400])
            return 1
        created_profile = True
        code, payload = api(port, headers, f"/profiles/{PROFILE}/launch", method="POST")
        final, _lines, seconds = launch_probe.wait_operation(port, headers, str(payload.get("id")))
        print(f"=== запуск профиля: {code} {final.get('status')} за {seconds:.1f}s")
        if final.get("status") != "succeeded":
            return 1

        print("=== 1. агент без провайдера")
        show("файл конфигурации агента", inside(SANDBOX, "cat", CONFIG_PATH))
        show("каталог конфигурации", inside(SANDBOX, "ls", "-la", "/home/agent/.config/opencode"))
        api_survey("страницы", ("/provider", "/config", "/session"), ("GET",))
        api_survey("API без пароля", ("/api/provider", "/api/config", "/api/app"), ("GET",))
        code, stored = api(port, headers, f"/profiles/{PROFILE}/password")
        password = str(stored.get("value")) if code == 200 and isinstance(stored, dict) else ""
        print(f"   пароль профиля получен из API: {bool(password)}")
        SCHEME[0] = find_scheme(password)
        providers_of("без конфигурации", password)
        models_in_cli("до записи")

        print("=== 2. запись конфигурации провайдера в работающую песочницу")
        show("tee (пользователь, stdin)", inside(SANDBOX, "tee", CONFIG_PATH, stdin=CONFIG))
        time.sleep(2.0)
        providers_of("после записи, без перезапуска", password)
        models_in_cli("после записи, до перезапуска")

        print("=== 3. перезапуск сервера")
        restart_server()
        providers_of("после перезапуска, сразу", password)
        appeared = wait_provider(password, "sbx-probe", 20.0)
        print(
            "   провайдер пробы появился после перезапуска: "
            + (f"через {appeared:.1f} с" if appeared is not None else "нет за 20 с")
        )
        providers_of("после перезапуска, позже", password)
        status, body = authorized("/api/config", password, SCHEME[0])
        print(
            f"   GET /api/config с паролем после перезапуска -> {status} {body[:500].replace(chr(10), ' ')}"
        )

        print("=== 4. ключ области песочницы после создания")
        code_, out, _, seconds = sbx(
            [
                "secret",
                "set-custom",
                "--sandbox",
                SANDBOX,
                "--host",
                HOST,
                "--env",
                ENV_KEY,
                "--value-stdin",
            ],
            stdin=MARK + "\n",
            timeout=60.0,
        )
        print(f"--- secret set-custom --sandbox: exit={code_} {seconds:.2f}s")
        print("   " + (out.strip() or "")[:300].replace(MARK, "<значение>").replace("\n", "\n   "))
        _, out, _, _ = sbx(["secret", "ls", "--json"], timeout=60.0)
        try:
            for item in json.loads(out).get("custom_secrets", []):
                if isinstance(item, dict) and item.get("env") == ENV_KEY:
                    placeholder = str(item.get("placeholder") or "")
                    print(
                        f"   запись: scope={item.get('scope')} placeholder={placeholder!r} "
                        f"маска={item.get('secret')}"
                    )
        except ValueError:
            print("   sbx secret ls не разобран")
        if MARK in out:
            print("   !!! ЗНАЧЕНИЕ КЛЮЧА НАЙДЕНО В sbx secret ls")
        env_in_session("новый сеанс", placeholder)
        show("sbx stop", sbx(["stop", SANDBOX]))
        show("sbx run --detach", sbx(["run", "--name", SANDBOX, "--detach"]))
        env_in_session("после остановки и запуска", placeholder)
        restart_server()
        env_in_server(ENV_KEY)
    finally:
        # Свои ключи убираем прямой командой, если они остались.
        _, out, _, _ = sbx(["secret", "ls", "--json"], timeout=60.0)
        try:
            items = json.loads(out).get("custom_secrets", [])
        except ValueError:
            items = []
        for item in items:
            if isinstance(item, dict) and item.get("env") == ENV_KEY and item.get("placeholder"):
                show(
                    "удаление ключа пробы",
                    sbx(
                        ["secret", "rm", "--placeholder", str(item["placeholder"]), "-f"],
                        timeout=60.0,
                    ),
                )
        if created_profile:
            code, _ = api(port, headers, f"/profiles/{PROFILE}", method="DELETE")
            print(f"--- удаление профиля: {code}")
        show(f"rm --force {SANDBOX}", sbx(["rm", "--force", SANDBOX]))
        for reference in sorted(set(pipeline_probe.template_tags()) - templates_before):
            show(f"template rm {reference}", sbx(["template", "rm", "--force", reference]))
        pipeline_probe.stop_core(proc, data_dir)
        print("ядро остановлено")
        print(
            "шаблонов после:", len(pipeline_probe.template_tags()), "| было:", len(templates_before)
        )
        print("песочницы после:", pipeline_probe.sandbox_names())
    return 0


if __name__ == "__main__":
    sys.exit(main())
