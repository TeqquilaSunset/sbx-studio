"""Ключи и переменные окружения на настоящем sbx (пакет 2.7, FR-SEC-01…04, FR-ENV-01…03).

Ядро запускается в настоящем режиме (без --demo) с отдельным каталогом данных
со стартовой библиотекой (даёт проба ``tools/checks/pipeline``). Запускаются
два профиля (работающие песочницы), далее через API и напрямую через CLI:

1. переменные образа (``GET /images/{id}/env``) и песочницы
   (``GET /sandboxes/{name}/env``) — имена, источники, пометки ключей;
2. запись пользовательского ключа операцией ``secret.set`` (значение только
   телом запроса), повторная запись с теми же хостом и переменной (замена
   значения), запись с явной заглушкой;
3. список ключей (``GET /secrets`` и ``sbx secret ls --json``): что видно —
   заглушка, а не значение; переменная во второй песочнице равна заглушке;
4. удаление операцией ``secret.remove`` (интерактивное меню в псевдотерминале)
   и прямой командой ``sbx secret rm --placeholder … -f``; удаление
   отсутствующего;
5. значения ключей не находятся в журналах, истории и ответах API;
6. очистка: ключи, профили, песочницы, добавленные шаблоны, ядро.

Запуск из корня репозитория:

    uv run --project core python -u tools/checks/secrets/run.py <каталог данных>

Проба создаёт только свои ключи с уникальными именами переменных; чужие ключи
не читаются и не удаляются. Значения ключей в вывод не попадают.
"""

from __future__ import annotations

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

ENV_A = "SBXSTUDIO_PROBE_A"
ENV_B = "SBXSTUDIO_PROBE_B"
PLACEHOLDER_B = "sbxstudio-probe-ph-b"
MARK_A = "sbxstudio-probe-marker-a-" + secrets.token_hex(8)
MARK_A2 = "sbxstudio-probe-marker-a2-" + secrets.token_hex(8)
MARK_B = "sbxstudio-probe-marker-b-" + secrets.token_hex(8)
MARKERS = (MARK_A, MARK_A2, MARK_B)
PROFILES = (
    ("probe-secrets", "sbxstudio-probe-secrets", 14199),
    ("probe-secrets-2", "sbxstudio-probe-secrets-2", 14200),
)
responses: list[str] = []


def call(
    port: int, headers: dict[str, str], path: str, *, method: str = "GET", body: object = None
) -> tuple[int, object]:
    code, payload = api(port, headers, path, method=method, body=body)
    text = json.dumps(payload, ensure_ascii=False, default=str)
    for marker in MARKERS:
        if marker in text:
            print(f"   !!! ЗНАЧЕНИЕ КЛЮЧА НАЙДЕНО В ОТВЕТЕ {method} {path}")
    responses.append(text)
    return code, payload


def operation(
    port: int, headers: dict[str, str], title: str, code: int, payload: object
) -> dict | None:
    print(f"=== {title}: -> {code}")
    if code != 202 or not isinstance(payload, dict):
        print("   ", json.dumps(payload, ensure_ascii=False)[:500])
        return None
    final, lines, seconds = launch_probe.wait_operation(port, headers, str(payload.get("id")))
    print(f"   статус: {final.get('status')} за {seconds:.1f}s")
    error = final.get("error")
    if error:
        print("   ошибка:", json.dumps(error, ensure_ascii=False)[:500])
    for step in final.get("steps", []):
        detail = step.get("detail")
        print(
            f"     {step.get('id'):9} {step.get('status'):10} {json.dumps(detail, ensure_ascii=False) if detail else ''}"
        )
    for marker in MARKERS:
        if marker in "\n".join(lines) or marker in json.dumps(final):
            print("   !!! ЗНАЧЕНИЕ КЛЮЧА НАЙДЕНО В ЖУРНАЛЕ ИЛИ ТЕЛЕ ОПЕРАЦИИ")
    own = launch_probe.own_log(lines)
    for line in own[:8]:
        print("     |", line[:160])
    return final


def secret_ls() -> dict:
    _, out, _, _ = launch_probe.sbx(["secret", "ls", "--json"], timeout=60.0)
    try:
        payload = json.loads(out)
    except ValueError:
        return {}
    return payload if isinstance(payload, dict) else {}


def custom_records(env: str) -> list[dict]:
    records = secret_ls().get("custom_secrets", [])
    matches = [item for item in records if isinstance(item, dict) and env in json.dumps(item)]
    return matches


def print_custom(title: str) -> None:
    records = secret_ls().get("custom_secrets", [])
    print(f"-- {title}: пользовательских ключей {len(records)}")
    for item in records:
        if not isinstance(item, dict):
            continue
        ours = any(env in json.dumps(item) for env in (ENV_A, ENV_B))
        print(
            "   ",
            ("СВОЙ " if ours else "чужой ")
            + (
                json.dumps(item, ensure_ascii=False)[:220]
                if ours
                else str(item.get("env") or item.get("name") or "?")
            ),
        )
    for marker in MARKERS:
        if marker in json.dumps(records):
            print("   !!! ЗНАЧЕНИЕ КЛЮЧА НАЙДЕНО В sbx secret ls")


def create_profile(
    port: int, headers: dict[str, str], profile_id: str, sandbox: str, host_port: int
) -> bool:
    code, view = call(
        port,
        headers,
        "/profiles",
        method="POST",
        body={
            "id": profile_id,
            "title": "Проба ключей",
            "image": launch_probe.IMAGE,
            "sandbox": {
                "name": sandbox,
                "mode": "server",
                "ports": [{"sandbox": 4096, "host": host_port}],
            },
            "launch": {"openClient": "none", "workspaceLink": False},
        },
    )
    print(f"--- профиль {profile_id}: POST /profiles -> {code}")
    if code != 201:
        print("   ", json.dumps(view, ensure_ascii=False)[:400])
        return False
    code, payload = call(port, headers, f"/profiles/{profile_id}/launch", method="POST")
    final = operation(port, headers, f"запуск профиля {profile_id}", code, payload)
    return final is not None and final.get("status") == "succeeded"


def show_env(title: str, payload: object, limit: int = 40) -> None:
    if not isinstance(payload, dict):
        print(f"-- {title}: {json.dumps(payload, ensure_ascii=False)[:300]}")
        return
    entries = payload.get("entries", payload)
    if not isinstance(entries, list):
        print(f"-- {title}: {list(payload)}")
        return
    print(f"-- {title}: {len(entries)} записей")
    for item in entries[:limit]:
        if isinstance(item, dict):
            value = item.get("value")
            shown = (
                "<скрыто?>"
                if item.get("secretLike")
                else (str(value)[:60] if value is not None else "")
            )
            print(
                f"     {item.get('name')} [{item.get('source')}]{' секрет?' if item.get('secretLike') else ''} = {shown}"
            )


def main() -> int:
    if len(sys.argv) != 2:
        print("нужен каталог данных с библиотекой (даёт tools/checks/pipeline)")
        return 2
    data_dir = Path(sys.argv[1]).resolve()
    templates_before = set(pipeline_probe.template_tags())
    proc, port, headers = pipeline_probe.start_core(data_dir)
    print(f"ядро запущено на порту {port}")
    created: list[str] = []
    (first_id, first_box, first_port), (second_id, second_box, second_port) = PROFILES
    try:
        if not launch_probe.build_image(port, headers):
            return 1
        if not create_profile(port, headers, first_id, first_box, first_port):
            return 1
        created.append(first_id)

        print("=== 1. переменные")
        code, payload = call(port, headers, f"/images/{launch_probe.IMAGE}/env")
        print(f"GET /images/{launch_probe.IMAGE}/env -> {code}")
        show_env("переменные образа", payload, limit=20)
        code, payload = call(port, headers, f"/sandboxes/{first_box}/env")
        print(f"GET /sandboxes/{first_box}/env -> {code}")
        show_env("переменные песочницы", payload, limit=60)
        result = inside(first_box, "printenv")
        print(
            f"   printenv внутри: exit={result[0]}, строк {len([l for l in result[1].splitlines() if '=' in l])}"
        )

        print("=== 2. запись ключей операцией")
        print_custom("до записи")
        code, payload = call(
            port,
            headers,
            "/secrets",
            method="POST",
            body={"hosts": ["probe-a.sbx-studio.invalid"], "env": ENV_A, "value": MARK_A},
        )
        final = operation(port, headers, "2a. запись A (хост + переменная)", code, payload)
        records = custom_records(ENV_A)
        print(f"   sbx secret ls: записей с {ENV_A} — {len(records)}")
        placeholder_a = ""
        for item in records:
            for key in ("placeholder", "placeholder_value", "value"):
                if isinstance(item.get(key), str) and item[key] and "marker" not in item[key]:
                    placeholder_a = placeholder_a or item[key]
        print(
            f"   заглушка A известна: {bool(placeholder_a)}; значение в списке: {any(m in json.dumps(records) for m in MARKERS)}"
        )
        code, payload = call(
            port,
            headers,
            "/secrets",
            method="POST",
            body={"hosts": ["probe-a.sbx-studio.invalid"], "env": ENV_A, "value": MARK_A2},
        )
        operation(port, headers, "2b. замена значения A (те же хост и переменная)", code, payload)
        print(f"   записей с {ENV_A} после замены: {len(custom_records(ENV_A))}")
        code, payload = call(
            port,
            headers,
            "/secrets",
            method="POST",
            body={
                "hosts": ["probe-b.sbx-studio.invalid"],
                "env": ENV_B,
                "placeholder": PLACEHOLDER_B,
                "value": MARK_B,
            },
        )
        operation(port, headers, "2c. запись B с явной заглушкой", code, payload)

        print("=== 3. списки")
        code, payload = call(port, headers, "/secrets")
        print(f"GET /secrets -> {code}")
        if isinstance(payload, dict):
            custom = payload.get("custom", [])
            print(
                f"   custom: {len(custom)}, service: {len(payload.get('service', []))}, envOnlyCount: {payload.get('envOnlyCount')}"
            )
            for item in custom:
                if isinstance(item, dict) and item.get("env") in (ENV_A, ENV_B):
                    print("    ", json.dumps(item, ensure_ascii=False)[:240])
        print_custom("после записи")
        if create_profile(port, headers, second_id, second_box, second_port):
            created.append(second_id)
            result = inside(second_box, "printenv", ENV_A)
            shown = result[1].strip()
            print(
                f"   printenv {ENV_A} во второй песочнице: exit={result[0]}, печатает значение: {bool(shown)}"
            )
            print(
                f"   равно заглушке A: {bool(shown) and shown == placeholder_a}; равно значению: {shown in (MARK_A, MARK_A2)}"
            )
            result = inside(second_box, "printenv", ENV_B)
            shown_b = result[1].strip()
            print(
                f"   printenv {ENV_B}: равно заглушке B: {shown_b == PLACEHOLDER_B}; равно значению: {shown_b == MARK_B}"
            )

        print("=== 4. удаление")
        code, payload = call(port, headers, "/secrets/remove", method="POST", body={"env": ENV_A})
        started = time.monotonic()
        final = operation(
            port, headers, "4a. удаление A операцией (интерактивное меню)", code, payload
        )
        print(
            f"   всего с подачей: {time.monotonic() - started:.1f}s; записей с {ENV_A}: {len(custom_records(ENV_A))}"
        )
        started = time.monotonic()
        result = launch_probe.sbx(
            ["secret", "rm", "--placeholder", PLACEHOLDER_B, "-f"], timeout=60.0
        )
        show("4b. sbx secret rm --placeholder … -f", result)
        print(
            f"   за {time.monotonic() - started:.1f}s; записей с {ENV_B}: {len(custom_records(ENV_B))}"
        )
        code, payload = call(
            port, headers, "/secrets/remove", method="POST", body={"env": "SBXSTUDIO_NO_SUCH_XYZ"}
        )
        operation(port, headers, "4c. удаление отсутствующего", code, payload)
        print_custom("после удаления")

        print("=== 5. значения в журналах и истории")
        found: list[str] = []
        for path in data_dir.rglob("*"):
            if not path.is_file():
                continue
            try:
                blob = path.read_bytes()
            except OSError:
                continue
            for marker in MARKERS:
                if marker.encode() in blob:
                    found.append(path.name)
        print(
            f"   файлов с значениями ключей в каталоге данных: {len(found)} {sorted(set(found))[:5]}"
        )
    finally:
        # Свои ключи убираем прямой командой, если операция не успела.
        for env, placeholder in ((ENV_A, None), (ENV_B, PLACEHOLDER_B)):
            if custom_records(env):
                args = (
                    ["secret", "rm", "--placeholder", placeholder, "-f"]
                    if placeholder
                    else ["secret", "rm", env, "-f"]
                )
                show(f"очистка {env}", launch_probe.sbx(args, timeout=60.0))
        print(
            f"   ключей пробы осталось: {len(custom_records(ENV_A)) + len(custom_records(ENV_B))}"
        )
        for profile_id in created:
            code, _ = call(port, headers, f"/profiles/{profile_id}", method="DELETE")
            print(f"--- удаление профиля {profile_id}: {code}")
        for _profile_id, sandbox, _port in PROFILES:
            show(f"rm --force {sandbox}", launch_probe.sbx(["rm", "--force", sandbox]))
        for reference in sorted(set(pipeline_probe.template_tags()) - templates_before):
            show(
                f"template rm {reference}",
                launch_probe.sbx(["template", "rm", "--force", reference]),
            )
        pipeline_probe.stop_core(proc, data_dir)
        print("ядро остановлено")
        print(
            "шаблонов после:", len(pipeline_probe.template_tags()), "| было:", len(templates_before)
        )
        print("песочницы после:", pipeline_probe.sandbox_names())
    return 0


if __name__ == "__main__":
    sys.exit(main())
