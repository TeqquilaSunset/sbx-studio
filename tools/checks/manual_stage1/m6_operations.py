# -*- coding: utf-8 -*-
"""M-6: завершение во время операции и повторный запуск (9.3.5, 10.6.6).

Два сценария на ядре в демо-режиме (рендер ``demo-agent-tools`` — операция
около 28 с с живым журналом):

А. Жёсткое завершение дерева процессов ядра в разгар операции (как сбой
   оболочки): ``taskkill /T /F`` по идентификатору из строки готовности.
   Проверки: дочерних процессов не осталось; после запуска на том же каталоге
   операция в истории со статусом ``interrupted``, файл журнала операции на
   месте, ядро работает.

Б. Штатный путь: ``sbx-studio stop`` в разгар той же операции. Проверки:
   остановка не дольше 5 секунд; после перезапуска операция ``interrupted``.

Запуск из корня репозитория:

    uv run --project core python tools/checks/manual_stage1/m6_operations.py \
        <временный каталог>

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

CHECK_PS = r"""
$names = "Name='python.exe' or Name='uv.exe' or Name='sbx-studio.exe' or Name='sbx-studio-core.exe'"
$probe = $args[0]
Get-CimInstance Win32_Process -Filter $names |
  Where-Object { $_.CommandLine -like "*$probe*" } |
  ForEach-Object { Write-Output ("ALIVE " + $_.ProcessId + " " + $_.Name) }
Write-Output "CHECK-DONE"
"""


def header_of(headers: dict[str, str], name: str) -> str:
    for key, value in headers.items():
        if key.lower() == name.lower():
            return value
    return ""


def http_json(url: str, *, method: str = "GET", data: bytes | None = None,
              headers: dict[str, str] | None = None, timeout: float = 10.0
              ) -> tuple[int, dict | list, dict[str, str]]:
    request = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as response:
            raw = response.read()
            payload = json.loads(raw) if raw else {}
            return response.status, payload, dict(response.headers)
    except urllib.error.HTTPError as error:
        body = error.read()
        try:
            payload = json.loads(body)
        except ValueError:
            payload = {"raw": body.decode("utf-8", errors="replace")}
        return error.code, payload, dict(error.headers)


def start_core(data_dir: Path) -> tuple[subprocess.Popen[bytes], int, str, int]:
    """Запускает ядро; возвращает процесс, порт, cookie и pid из строки готовности."""
    proc = subprocess.Popen(
        ["uv", "run", "sbx-studio", "serve", "--demo",
         "--data-dir", str(data_dir), "--port", "0"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=REPO_CORE,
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
    return proc, port, cookie, int(ready["pid"])


def stop_core(proc: subprocess.Popen[bytes], data_dir: Path) -> None:
    subprocess.run(
        ["uv", "run", "sbx-studio", "stop", "--data-dir", str(data_dir)],
        cwd=REPO_CORE, capture_output=True, timeout=30.0, check=False,
    )
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()


def leftover_processes(data_dir: Path) -> list[str]:
    script = Path(data_dir.parent / "check_leftover.ps1")
    script.parent.mkdir(parents=True, exist_ok=True)
    script.write_text(CHECK_PS, encoding="utf-8")
    out = subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass",
         "-File", str(script), str(data_dir)],
        capture_output=True, text=True, check=False,
    )
    return [row for row in out.stdout.splitlines() if row.startswith("ALIVE")]


def submit_render(port: int, cookie: str) -> tuple[str, str]:
    code, payload, _ = http_json(
        f"http://127.0.0.1:{port}/api/v1/images/demo-agent-tools/render",
        method="POST", data=b"{}",
        headers={"Cookie": cookie, "X-Sbx-Studio": "1"},
    )
    if code != 202:
        raise RuntimeError(f"render submit failed: {code} {json.dumps(payload)[:200]}")
    return str(payload["id"]), str(payload.get("status"))


def operation_status(port: int, cookie: str, op_id: str) -> tuple[str, int]:
    code, payload, _ = http_json(
        f"http://127.0.0.1:{port}/api/v1/operations/{op_id}",
        headers={"Cookie": cookie},
    )
    if code != 200:
        raise RuntimeError(f"operation read failed: {code}")
    return str(payload.get("status")), len(payload.get("steps", []))


def log_lines(data_dir: Path, op_id: str) -> int:
    log_file = data_dir / "logs" / "operations" / f"{op_id}.log"
    if not log_file.is_file():
        return -1
    return len(log_file.read_text(encoding="utf-8", errors="replace").splitlines())


def scenario_a(work: Path) -> list[str]:
    """Жёсткое завершение дерева в разгар операции."""
    data_dir = work / "a-data"
    results: list[str] = []
    proc, port, cookie, pid = start_core(data_dir)
    op_id, status = submit_render(port, cookie)
    results.append(f"А: операция {op_id[:8]}… запущена, статус {status}")
    time.sleep(6.0)
    status, steps = operation_status(port, cookie, op_id)
    lines = log_lines(data_dir, op_id)
    results.append(f"А: через 6 с статус {status}, шагов {steps}, строк журнала {lines}")
    # Жёсткое завершение дерева, как сбой оболочки
    kill = subprocess.run(
        ["taskkill", "/T", "/F", "/PID", str(pid)], capture_output=True, check=False
    )
    results.append(f"А: taskkill /T /F код {kill.returncode}")
    time.sleep(2.0)
    leftovers = leftover_processes(data_dir)
    results.append(
        "А: процессов ядра не осталось" if not leftovers
        else f"А: ОСТАЛИСЬ ПРОЦЕССЫ: {leftovers}"
    )
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()

    # Повторный запуск на том же каталоге
    proc2, port2, cookie2, _ = start_core(data_dir)
    try:
        code, payload, _ = http_json(
            f"http://127.0.0.1:{port2}/api/v1/operations",
            headers={"Cookie": cookie2},
        )
        items = payload.get("items", []) if isinstance(payload, dict) else []
        found = [op for op in items if op.get("id") == op_id]
        if found:
            results.append(
                f"А: после перезапуска операция в истории, статус {found[0].get('status')}"
            )
            if found[0].get("status") != "interrupted":
                results.append("А: СТАТУС НЕ interrupted")
        else:
            results.append("А: ОПЕРАЦИИ НЕТ В ИСТОРИИ после перезапуска")
        lines_after = log_lines(data_dir, op_id)
        results.append(
            f"А: журнал операции на месте: {lines_after >= 0} ({max(lines_after, 0)} строк)"
        )
        code, _, _ = http_json(
            f"http://127.0.0.1:{port2}/api/v1/network/groups", headers={"Cookie": cookie2}
        )
        results.append(f"А: ядро работает (список групп отвечает {code})")
    finally:
        stop_core(proc2, data_dir)
    leftovers = leftover_processes(data_dir)
    results.append(
        "А: после остановки процессов нет" if not leftovers
        else f"А: ПОСЛЕ ОСТАНОВКИ ЕСТЬ ПРОЦЕССЫ: {leftovers}"
    )
    return results


def scenario_b(work: Path) -> list[str]:
    """Штатный stop в разгар операции."""
    data_dir = work / "b-data"
    results: list[str] = []
    proc, port, cookie, _ = start_core(data_dir)
    op_id, status = submit_render(port, cookie)
    results.append(f"Б: операция {op_id[:8]}… запущена, статус {status}")
    time.sleep(6.0)
    started = time.monotonic()
    out = subprocess.run(
        ["uv", "run", "sbx-studio", "stop", "--data-dir", str(data_dir)],
        cwd=REPO_CORE, capture_output=True, text=True, timeout=30.0, check=False,
    )
    elapsed = time.monotonic() - started
    try:
        payload = json.loads(out.stdout)
    except ValueError:
        payload = {}
    within = "в пределах" if elapsed <= 5.0 else "СВЕРХ ПРЕДЕЛА"
    results.append(
        f"Б: stop во время операции: {elapsed:.2f} с, stopped={payload.get('stopped')}"
        f" (предел 5 с) — {within}"
    )
    try:
        proc.wait(timeout=10)
    except subprocess.TimeoutExpired:
        proc.kill()
    leftovers = leftover_processes(data_dir)
    results.append(
        "Б: процессов ядра не осталось" if not leftovers
        else f"Б: ОСТАЛИСЬ ПРОЦЕССЫ: {leftovers}"
    )

    proc2, port2, cookie2, _ = start_core(data_dir)
    try:
        code, payload, _ = http_json(
            f"http://127.0.0.1:{port2}/api/v1/operations",
            headers={"Cookie": cookie2},
        )
        items = payload.get("items", []) if isinstance(payload, dict) else []
        found = [op for op in items if op.get("id") == op_id]
        if found:
            results.append(
                f"Б: после перезапуска операция в истории, статус {found[0].get('status')}"
            )
            if found[0].get("status") != "interrupted":
                results.append("Б: СТАТУС НЕ interrupted")
        else:
            results.append("Б: ОПЕРАЦИИ НЕТ В ИСТОРИИ после перезапуска")
    finally:
        stop_core(proc2, data_dir)
    return results


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    work = Path(sys.argv[1]).resolve()
    work.mkdir(parents=True, exist_ok=True)
    failures: list[str] = []

    results_a = scenario_a(work)
    print("--- Сценарий А: жёсткое завершение (taskkill /T /F) ---")
    for row in results_a:
        print(row)

    results_b = scenario_b(work)
    print("--- Сценарий Б: штатный stop во время операции ---")
    for row in results_b:
        print(row)

    for row in results_a + results_b:
        for marker in ("ОСТАЛИСЬ", "НЕ interrupted", "НЕТ В ИСТОРИИ",
                       "СВЕРХ ПРЕДЕЛА", "stopped=False", "не осталось=False"):
            if marker in row:
                failures.append(row)
    if failures:
        print("ИТОГ: не работает")
        return 1
    print("ИТОГ: работает")
    return 0


if __name__ == "__main__":
    sys.exit(main())
