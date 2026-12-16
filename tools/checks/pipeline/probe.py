"""Конвейер сборки образа на настоящем sbx (пакет 2.3, T-2.3.2…T-2.3.5).

Ядро запускается в настоящем режиме (без --demo) с отдельным каталогом данных;
далее через API:

1. создаётся стартовая библиотека (образ ``opencode`` без инструментов);
2. предпроверка до рендера — ``rendered=false``;
3. подаётся сборка ``POST /images/opencode/build``; операция опрашивается до
   завершения (печатаются переходы шагов);
4. отчёт ``GET /images/opencode/report``; шаблон сверяется с ``sbx template ls``,
   сборочной песочницы в ``sbx ls`` быть не должно;
5. повторная сборка того же образа — рендер и сборка из кеша;
6. очистка: шаблон пробы удаляется, сборщик китов останавливается, ядро
   останавливается.

Запуск из корня репозитория:

    uv run --project core python tools/checks/pipeline/probe.py <каталог данных> [образ]

Билеты и cookie в вывод не попадают.
"""

from __future__ import annotations

import json
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
REPO_CORE = REPO_ROOT / "core"

BUILD_TIMEOUT_S = 40 * 60.0
TEMPLATE_PREFIX = "docker.io/library/"


def header_of(headers: dict[str, str], name: str) -> str:
    for key, value in headers.items():
        if key.lower() == name.lower():
            return value
    return ""


def http_json(
    url: str,
    *,
    method: str = "GET",
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 30.0,
) -> tuple[int, object, dict[str, str]]:
    request = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as response:
            raw = response.read()
            return response.status, (json.loads(raw) if raw else {}), dict(response.headers)
    except urllib.error.HTTPError as error:
        body = error.read()
        try:
            payload = json.loads(body)
        except ValueError:
            payload = {"raw": body.decode("utf-8", errors="replace")}
        return error.code, payload, dict(error.headers)


def sbx_json(args: list[str]) -> tuple[int, object]:
    done = subprocess.run(
        ["sbx", *args],
        capture_output=True,
        check=False,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
        stdin=subprocess.DEVNULL,
    )
    try:
        return done.returncode, json.loads(done.stdout)
    except ValueError:
        return done.returncode, done.stdout[:300] + done.stderr[:300]


def start_core(data_dir: Path) -> tuple[subprocess.Popen[bytes], int, dict[str, str]]:
    proc = subprocess.Popen(
        [
            "uv",
            "run",
            "sbx-studio",
            "serve",
            "--data-dir",
            str(data_dir),
            "--port",
            "0",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        cwd=REPO_CORE,
    )
    deadline = time.monotonic() + 60.0
    ready: dict[str, object] = {}
    while time.monotonic() < deadline:
        line = proc.stdout.readline()
        if not line:
            if proc.poll() is not None:
                err = proc.stderr.read().decode("utf-8", errors="replace")
                raise RuntimeError(f"core exited: {err[-400:]}")
            continue
        text = line.decode("utf-8", errors="replace").strip()
        if text.startswith("{") and '"ready"' in text:
            ready = json.loads(text)
            break
    if not ready:
        raise RuntimeError("ready line did not arrive")
    port = int(ready["port"])
    ticket = str(ready["ticket"])
    code, _, headers = http_json(
        f"http://127.0.0.1:{port}/api/v1/auth/session",
        method="POST",
        data=json.dumps({"ticket": ticket}).encode(),
        headers={"Content-Type": "application/json", "X-Sbx-Studio": "1"},
    )
    if code != 204:
        raise RuntimeError(f"ticket exchange failed: {code}")
    cookie = header_of(headers, "Set-Cookie").split(";", 1)[0]
    return proc, port, {"Cookie": cookie, "X-Sbx-Studio": "1", "Content-Type": "application/json"}


def stop_core(proc: subprocess.Popen[bytes], data_dir: Path) -> None:
    subprocess.run(
        ["uv", "run", "sbx-studio", "stop", "--data-dir", str(data_dir)],
        cwd=REPO_CORE,
        capture_output=True,
        timeout=30,
        check=False,
    )
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()


def api(
    port: int,
    headers: dict[str, str],
    path: str,
    *,
    method: str = "GET",
    body: object | None = None,
) -> tuple[int, object]:
    data = json.dumps(body).encode() if body is not None else None
    return http_json(
        f"http://127.0.0.1:{port}/api/v1{path}",
        method=method,
        data=data,
        headers=headers,
        timeout=120,
    )[:2]


def template_tags() -> list[str]:
    _, items = sbx_json(["template", "ls", "--format", "json"])
    if not isinstance(items, list):
        return []
    return sorted(f"{item.get('repository')}:{item.get('tag')}" for item in items)


def sandbox_names() -> list[str]:
    _, items = sbx_json(["ls", "--format", "json"])
    if not isinstance(items, list):
        return []
    return sorted(f"{item.get('name')} ({item.get('status')})" for item in items)


def wait_operation(port: int, headers: dict[str, str], op_id: str) -> tuple[dict, list[str]]:
    """Опрашивает операцию до терминального статуса; печатает смены шагов."""
    last_steps: dict[str, str] = {}
    last_progress: list[object] = [None]
    log_from = 0
    log_lines: list[str] = []
    started = time.monotonic()
    while time.monotonic() - started < BUILD_TIMEOUT_S:
        code, operation = api(port, headers, f"/operations/{op_id}")
        if code != 200 or not isinstance(operation, dict):
            raise RuntimeError(f"operation read failed: {code}")
        status = str(operation.get("status"))
        for step in operation.get("steps", []):
            step_id = str(step.get("id"))
            state = str(step.get("status"))
            if last_steps.get(step_id) != state:
                last_steps[step_id] = state
                detail = step.get("detail")
                print(
                    f"   [{time.monotonic() - started:7.1f}s] шаг {step_id}: {state}"
                    + (f" {detail}" if detail else "")
                )
        code, page = api(port, headers, f"/operations/{op_id}/log?from={log_from}")
        if code == 200 and isinstance(page, dict):
            lines = page.get("lines", [])
            for line in lines:
                text = line.get("text", "") if isinstance(line, dict) else str(line)
                log_lines.append(text)
            # `next` — первая непрочитанная строка; 0 означает конец журнала,
            # тогда следующее чтение идёт со строки за последней прочитанной.
            following = int(page.get("next", 0))
            if following:
                log_from = following
            elif lines and isinstance(lines[-1], dict):
                log_from = int(lines[-1].get("line", log_from - 1)) + 1
        progress = operation.get("progress")
        progress_key = json.dumps(progress, sort_keys=True) if progress else None
        if progress_key != last_progress[0]:
            last_progress[0] = progress_key
            print(f"   [{time.monotonic() - started:7.1f}s] прогресс: {progress_key}")
        if status in ("succeeded", "failed", "cancelled", "interrupted"):
            return operation, log_lines
        time.sleep(2.0)
    raise RuntimeError("build operation did not finish in time")


def version_of(port: int, headers: dict[str, str], image: str) -> str | None:
    code, report = api(port, headers, f"/images/{image}/report")
    if code == 200 and isinstance(report, dict):
        return str(report.get("version"))
    code, document = api(port, headers, f"/images/{image}")
    return str(document.get("version")) if code == 200 and isinstance(document, dict) else None


def run_operation(port: int, headers: dict[str, str], title: str, code: int, operation: object) -> object:
    """Печатает исход поданной операции (шаги кратко) и возвращает её итог."""
    print(f"--- {title}: -> {code}")
    if code != 202 or not isinstance(operation, dict):
        print("   ", json.dumps(operation, ensure_ascii=False)[:400])
        return None
    final, _ = wait_operation(port, headers, str(operation.get("id")))
    print(f"   статус: {final.get('status')}")
    if final.get("error"):
        print("   ошибка:", json.dumps(final.get("error"), ensure_ascii=False)[:600])
    return final


def probe_templates(
    port: int, headers: dict[str, str], image: str, version: str | None, data_dir: Path
) -> None:
    """Шаблоны и тары (T-2.3.6…10): список, экспорт, удаление, импорт — если маршрут есть."""
    code, templates = api(port, headers, "/templates")
    if code != 200:
        print(f"шаблоны: GET /templates -> {code} (пакет ещё не слит) — пропуск")
        return
    reference = f"docker.io/library/{image}:{version}"
    present = isinstance(templates, list) and any(
        isinstance(item, dict) and item.get("reference") == reference for item in templates
    )
    print(f"шаблоны: {len(templates) if isinstance(templates, list) else '?'}; шаблон образа на месте: {present}")
    if not present:
        print("   шаблона нет — сборка не дошла до шага template; экспорт/импорт пропущены")
        return
    for item in templates if isinstance(templates, list) else []:
        if isinstance(item, dict) and item.get("reference") == reference:
            print("   ", json.dumps(item, ensure_ascii=False)[:400])

    started = time.monotonic()
    code, operation = api(port, headers, f"/images/{image}/export", method="POST")
    final = run_operation(port, headers, "экспорт тара", code, operation)
    print(f"   за {time.monotonic() - started:.1f}s; статус: {final.get('status') if final else None}")
    code, tars = api(port, headers, "/tars")
    print(f"тары: {code}", json.dumps(tars, ensure_ascii=False)[:900])

    code, operation = api(port, headers, "/templates/remove", method="POST", body={"reference": reference})
    run_operation(port, headers, "удаление шаблона", code, operation)
    code, templates = api(port, headers, "/templates")
    print(
        "шаблон после удаления есть:",
        isinstance(templates, list)
        and any(isinstance(item, dict) and item.get("reference") == reference for item in templates),
    )

    tar_path = None
    if isinstance(tars, list):
        for item in tars:
            if isinstance(item, dict) and item.get("template") == reference:
                tar_path = str(data_dir / "library" / ".studio" / "dist" / str(item.get("name")))
    if tar_path is None:
        print("импорт пропущен: тар с таким шаблоном не найден")
        return
    code, operation = api(port, headers, "/templates/import", method="POST", body={"path": tar_path})
    run_operation(port, headers, "импорт тара", code, operation)
    code, templates = api(port, headers, "/templates")
    print(
        "шаблон после импорта есть:",
        isinstance(templates, list)
        and any(isinstance(item, dict) and item.get("reference") == reference for item in templates),
    )


def main() -> int:
    if len(sys.argv) < 2:
        print("нужен временный каталог данных")
        return 2
    data_dir = Path(sys.argv[1]).resolve()
    image = sys.argv[2] if len(sys.argv) > 2 else "opencode"
    data_dir.mkdir(parents=True, exist_ok=True)
    templates_before = template_tags()
    print("шаблонов до:", len(templates_before), "| песочницы до:", sandbox_names())

    proc, port, headers = start_core(data_dir)
    print(f"ядро запущено на порту {port}")
    code, report = api(port, headers, "/system/status")
    print("статус:", code, json.dumps(report, ensure_ascii=False)[:300])
    try:
        library_dir = data_dir / "library"
        code, body = api(
            port, headers, "/onboarding/library", method="POST", body={"path": str(library_dir)}
        )
        print("стартовая библиотека:", code, json.dumps(body, ensure_ascii=False)[:200])
        # Повторный запуск в тот же каталог: библиотека уже есть — это не ошибка.
        existing = code == 409 and isinstance(body, dict) and "already_exists" in json.dumps(body)
        if code != 201 and not existing:
            return 1

        code, pre = api(port, headers, f"/images/{image}/preflight", method="POST")
        print("предпроверка до рендера:", code, json.dumps(pre, ensure_ascii=False)[:300])

        for attempt in ("первая сборка", "повторная сборка"):
            started = time.monotonic()
            code, operation = api(port, headers, f"/images/{image}/build", method="POST")
            print(f"--- {attempt}: POST build -> {code}")
            if code != 202:
                print("   ", json.dumps(operation, ensure_ascii=False)[:400])
                return 1
            op_id = str(operation.get("id"))
            final, log_lines = wait_operation(port, headers, op_id)
            print(f"   статус: {final.get('status')} за {time.monotonic() - started:.1f}s")
            error = final.get("error")
            if error:
                print("   ошибка:", json.dumps(error, ensure_ascii=False)[:600])
            print(f"   строк журнала: {len(log_lines)}")
            for line in log_lines[:6]:
                print("     |", line[:160])
            print("     …")
            for line in log_lines[-8:]:
                print("     |", line[:160])
            code, report = api(port, headers, f"/images/{image}/report")
            print(f"   отчёт: {code}")
            if code == 200 and isinstance(report, dict):
                summary = {
                    key: report.get(key)
                    for key in (
                        "kitTag",
                        "template",
                        "passed",
                        "failed",
                        "skipped",
                        "durationSec",
                        "sandbox",
                    )
                }
                print("   ", json.dumps(summary, ensure_ascii=False))
                for check in report.get("checks", []):
                    print("     ", check.get("status"), check.get("id"), "-", check.get("detail"))
            else:
                print("   ", json.dumps(report, ensure_ascii=False)[:300])
            time.sleep(3.0)
            print("   песочницы после:", sandbox_names())

        code, pre = api(port, headers, f"/images/{image}/preflight", method="POST")
        if code == 200 and isinstance(pre, dict):
            print(
                "предпроверка после сборки: rendered =",
                pre.get("rendered"),
                "| ассеты:",
                [(a.get("target"), a.get("cached")) for a in pre.get("assets", [])],
                "| ready =",
                pre.get("ready"),
                "| problems:",
                pre.get("problems"),
            )
        probe_templates(port, headers, image, version_of(port, headers, image), data_dir)
        templates_after = template_tags()
    finally:
        stop_core(proc, data_dir)
        print("ядро остановлено")

    added = sorted(set(templates_after) - set(templates_before))
    print("новые шаблоны:", added)
    for reference in added:
        done = subprocess.run(
            ["sbx", "template", "rm", "--force", reference],
            capture_output=True,
            check=False,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
            stdin=subprocess.DEVNULL,
        )
        print(
            f"   template rm {reference}: exit={done.returncode} {(done.stdout + done.stderr).strip()[:120]}"
        )
    subprocess.run(["sbx", "stop", "sbx-kit-builder"], capture_output=True, check=False, timeout=60)
    print("шаблонов после очистки:", len(template_tags()), "| песочницы:", sandbox_names())
    return 0


if __name__ == "__main__":
    sys.exit(main())
