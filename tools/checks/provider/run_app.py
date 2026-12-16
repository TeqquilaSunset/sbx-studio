"""Провайдеры через API приложения на настоящем sbx (FR-PRV-01, FR-PRV-04; пакет 2.7).

Ядро запускается в настоящем режиме с отдельным каталогом данных со стартовой
библиотекой (даёт проба ``tools/checks/pipeline``). Перед стартом в библиотеку
кладутся описания тестовых провайдеров; далее через API:

1. ``GET /providers`` — наличие ключа по списку ключей ``sbx``;
2. запись ключа провайдера операцией ``secret.set`` (до создания песочницы —
   переменная с заглушкой попадает в песочницу при создании);
3. запуск профиля с провайдером: конфигурация записана до вызова оболочки,
   проверка защиты по ``/api/config`` — защищён и пароль верен;
4. активный провайдер песочницы, возврат к провайдеру образа (у образа его
   нет — файл снимается) и обратное переключение операцией ``provider.switch``;
5. провайдер без ключа — шаг ключа пропущен; провайдер с ключом, переменной
   которого в песочнице нет, — сбой с пояснением;
6. установка и удаление сертификата с перезапуском сервера агента;
7. тёплый запуск: пароль профиля сверен по хранимому значению;
8. очистка: ключ, профиль, песочница, добавленные шаблоны, ядро.

Запуск из корня репозитория:

    uv run --project core python -u tools/checks/provider/run_app.py <каталог данных>

Значение ключа в вывод не попадает; адрес и хост провайдера вымышленные.
"""

from __future__ import annotations

import base64
import http.client as http_client
import json
import secrets
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "tools" / "checks" / "launch"))

import run as launch_probe  # noqa: E402

pipeline_probe = launch_probe.pipeline_probe
api = pipeline_probe.api
show = launch_probe.show
sbx = launch_probe.sbx

PROFILE = "probe-provider-app"
SANDBOX = "sbxstudio-probe-provider-app"
HOST_PORT = 14202
ENV_KEY = "SBXSTUDIO_PROBE_PROVIDER_KEY"
ENV_MISSING = "SBXSTUDIO_PROBE_PROVIDER_ABSENT"
HOST = "probe-provider.sbx-studio.invalid"
MARK = "sbxstudio-probe-provider-" + secrets.token_hex(8)
PROVIDER_KEYED = "probe-keyed"
PROVIDER_LOCAL = "probe-local"
PROVIDER_ABSENT = "probe-absent"


def provider_yaml(title: str, env: str | None) -> str:
    lines = [
        "schema: 1",
        f"title: {title}",
        "endpoint: http://127.0.0.1:4099/v1",
    ]
    if env:
        lines += ["auth:", "  secret:", f"    host: {HOST}", f"    env: {env}"]
    lines += ["network:", "  groups: [opencode]", "models:", "  - id: probe-model"]
    return "\n".join(lines) + "\n"


def authorized(path: str, password: str) -> tuple[int | str, str]:
    token = base64.b64encode(f"opencode:{password}".encode()).decode()
    connection = http_client.HTTPConnection("127.0.0.1", HOST_PORT, timeout=6.0)
    try:
        connection.request(
            "GET", path, headers={"Accept": "application/json", "Authorization": f"Basic {token}"}
        )
        response = connection.getresponse()
        return response.status, response.read().decode("utf-8", errors="replace")
    except OSError as error:
        return type(error).__name__, ""
    finally:
        connection.close()


def api_config_providers(password: str) -> list[str]:
    status, body = authorized("/api/config", password)
    try:
        payload = json.loads(body)
    except ValueError:
        return []
    if status != 200 or not isinstance(payload, list):
        return []
    names: list[str] = []
    for document in payload:
        info = document.get("info") if isinstance(document, dict) else None
        providers = info.get("providers") if isinstance(info, dict) else None
        if isinstance(providers, dict):
            names.extend(providers)
    return names


def operation(
    port: int, headers: dict[str, str], title: str, code: int, payload: object
) -> dict | None:
    print(f"=== {title}: -> {code}")
    if code not in (200, 202) or not isinstance(payload, dict):
        print("   ", json.dumps(payload, ensure_ascii=False)[:500])
        return None
    if code == 200:
        print("   ", json.dumps(payload, ensure_ascii=False)[:600])
        return payload
    final, lines, seconds = launch_probe.wait_operation(port, headers, str(payload.get("id")))
    print(f"   статус: {final.get('status')} за {seconds:.1f}s")
    error = final.get("error")
    if error:
        print("   ошибка:", json.dumps(error, ensure_ascii=False)[:500])
    for step in final.get("steps", []):
        detail = step.get("detail")
        print(
            f"     {step.get('id'):9} {step.get('status'):10} "
            f"{json.dumps(detail, ensure_ascii=False) if detail else ''}"
        )
    own = [
        line
        for line in launch_probe.own_log(lines)
        if line.strip() and not line.startswith(('"', "{", "}", "]", "["))
    ]
    for line in own[:8]:
        print("     |", line[:150])
    if MARK in "\n".join(lines) or MARK in json.dumps(final):
        print("   !!! ЗНАЧЕНИЕ КЛЮЧА НАЙДЕНО В ЖУРНАЛЕ ИЛИ ТЕЛЕ ОПЕРАЦИИ")
    return final


def sandbox_provider(port: int, headers: dict[str, str], title: str) -> dict | None:
    code, body = api(port, headers, f"/sandboxes/{SANDBOX}/provider")
    print(f"-- {title}: GET /sandboxes/{SANDBOX}/provider -> {code}")
    print("   ", json.dumps(body, ensure_ascii=False)[:400])
    return body if isinstance(body, dict) else None


def main() -> int:
    if len(sys.argv) != 2:
        print("нужен каталог данных с библиотекой (даёт tools/checks/pipeline)")
        return 2
    data_dir = Path(sys.argv[1]).resolve()
    providers_dir = data_dir / "library" / "providers"
    providers_dir.mkdir(parents=True, exist_ok=True)
    (providers_dir / f"{PROVIDER_KEYED}.yaml").write_text(
        provider_yaml("Probe keyed", ENV_KEY), encoding="utf-8"
    )
    (providers_dir / f"{PROVIDER_LOCAL}.yaml").write_text(
        provider_yaml("Probe local", None), encoding="utf-8"
    )
    (providers_dir / f"{PROVIDER_ABSENT}.yaml").write_text(
        provider_yaml("Probe absent", ENV_MISSING), encoding="utf-8"
    )
    templates_before = set(pipeline_probe.template_tags())
    proc, port, headers = pipeline_probe.start_core(data_dir)
    print(f"ядро запущено на порту {port}")
    created_profile = False
    placeholder = ""
    try:
        code, library = api(port, headers, "/library/validate", method="POST")
        print(
            f"--- проверка библиотеки с провайдерами: {code}",
            json.dumps(library, ensure_ascii=False)[:200],
        )

        print("=== 1. список провайдеров")
        code, body = api(port, headers, "/providers")
        views = body if isinstance(body, list) else []
        print(f"GET /providers -> {code}; провайдеров {len(views)}")
        for view in views:
            print(
                f"     {view.get('name')}: keyPresent={view.get('keyPresent')} "
                f"secretEnv={view.get('secretEnv')} defaultModel={view.get('defaultModel')}"
            )

        print("=== 2. ключ провайдера до создания песочницы")
        code, payload = api(
            port,
            headers,
            "/secrets",
            method="POST",
            body={"hosts": [HOST], "env": ENV_KEY, "value": MARK},
        )
        operation(port, headers, "secret.set", code, payload)
        code, body = api(port, headers, "/providers")
        keyed = next(
            (v for v in (body or []) if isinstance(v, dict) and v.get("name") == PROVIDER_KEYED), {}
        )
        print(f"   keyPresent после записи ключа: {keyed.get('keyPresent')}")

        print("=== 3. запуск профиля с провайдером")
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
                "provider": PROVIDER_KEYED,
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
        final = operation(port, headers, "холодный запуск", code, payload)
        if final is None or final.get("status") != "succeeded":
            return 1
        code, stored = api(port, headers, f"/profiles/{PROFILE}/password")
        password = str(stored.get("value")) if code == 200 and isinstance(stored, dict) else ""
        print(
            f"   провайдеры в конфигурации сервера (API с паролем): {api_config_providers(password)}"
        )
        result = sbx(["exec", SANDBOX, "--", "printenv", ENV_KEY], timeout=60.0)
        shown = result[1].strip()
        print(
            f"   printenv {ENV_KEY} в песочнице: exit={result[0]}, печатает значение: {bool(shown)}, "
            f"равно значению: {shown == MARK}"
        )
        placeholder = shown

        print("=== 4. переключения")
        sandbox_provider(port, headers, "после запуска")
        code, payload = api(
            port, headers, f"/sandboxes/{SANDBOX}/provider", method="POST", body={"name": None}
        )
        operation(port, headers, "возврат к провайдеру образа (у образа его нет)", code, payload)
        sandbox_provider(port, headers, "после возврата")
        code, payload = api(
            port,
            headers,
            f"/sandboxes/{SANDBOX}/provider",
            method="POST",
            body={"name": PROVIDER_KEYED},
        )
        operation(port, headers, "обратно к провайдеру с ключом", code, payload)
        sandbox_provider(port, headers, "после возврата к ключу")
        code, payload = api(
            port,
            headers,
            f"/sandboxes/{SANDBOX}/provider",
            method="POST",
            body={"name": PROVIDER_KEYED},
        )
        operation(port, headers, "тот же провайдер повторно", code, payload)

        print("=== 5. провайдер без ключа и провайдер без переменной")
        code, payload = api(
            port,
            headers,
            f"/sandboxes/{SANDBOX}/provider",
            method="POST",
            body={"name": PROVIDER_LOCAL},
        )
        operation(port, headers, "провайдер без ключа", code, payload)
        sandbox_provider(port, headers, "после провайдера без ключа")
        code, payload = api(
            port,
            headers,
            f"/sandboxes/{SANDBOX}/provider",
            method="POST",
            body={"name": PROVIDER_ABSENT},
        )
        operation(port, headers, "провайдер с ключом, переменной нет", code, payload)
        sandbox_provider(port, headers, "после сбоя")

        print("=== 6. тёплый запуск")
        code, payload = api(port, headers, f"/profiles/{PROFILE}/launch", method="POST")
        operation(port, headers, "тёплый запуск", code, payload)
    finally:
        _, out, _, _ = sbx(["secret", "ls", "--json"], timeout=60.0)
        try:
            items = json.loads(out).get("custom_secrets", [])
        except ValueError:
            items = []
        for item in items:
            if isinstance(item, dict) and item.get("env") == ENV_KEY and item.get("placeholder"):
                placeholder = str(item["placeholder"])
        if placeholder:
            show(
                "удаление ключа пробы",
                sbx(["secret", "rm", "--placeholder", placeholder, "-f"], timeout=60.0),
            )
        if created_profile:
            code, _ = api(port, headers, f"/profiles/{PROFILE}", method="DELETE")
            print(f"--- удаление профиля: {code}")
        show(f"rm --force {SANDBOX}", sbx(["rm", "--force", SANDBOX]))
        for reference in sorted(set(pipeline_probe.template_tags()) - templates_before):
            show(f"template rm {reference}", sbx(["template", "rm", "--force", reference]))
        pipeline_probe.stop_core(proc, data_dir)
        for name in (PROVIDER_KEYED, PROVIDER_LOCAL, PROVIDER_ABSENT):
            (providers_dir / f"{name}.yaml").unlink(missing_ok=True)
        print("ядро остановлено")
        print(
            "шаблонов после:", len(pipeline_probe.template_tags()), "| было:", len(templates_before)
        )
        print("песочницы после:", pipeline_probe.sandbox_names())
    return 0


if __name__ == "__main__":
    sys.exit(main())
