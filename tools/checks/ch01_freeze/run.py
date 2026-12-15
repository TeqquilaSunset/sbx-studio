# -*- coding: utf-8 -*-
"""Проверка CH-01: заморозка ядра PyInstaller и запуск как из оболочки.

Собирает минимальное ядро спецификацией ``packaging/sbx-studio-core.spec``
(режим с каталогом), затем:

- замеряет старт до строки готовности (холодный и тёплые запуски);
- проверяет маршруты контракта (билеты с пропуском и без, выход) и эхо
  веб-сокета;
- убеждается, что подпроцесс asyncio, pywinpty, keyring и truststore
  работают в замороженном виде (строки ``[ch01]`` в выводе ошибок);
- проверяет перезапуск после падения (окружение ``SBX_CORE_CRASH`` и
  принудительное завершение процесса);
- проверяет слежку за родителем (``--parent-pid``);
- снимает журнал угроз Защитника Windows до и после прогонов.

Сырые выводы остаются в ``out/`` (каталог не попадает в репозиторий).
Итог — сводка на стандартном выводе и ``out/summary.json``; числа и выводы
переносятся в ``RESULTS.md``.

Запуск (из каталога ``core/``):

    uv run python ../tools/checks/ch01_freeze/run.py [--skip-build] [--dist ПУТЬ]
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import shutil
import subprocess
import sys
import time
from pathlib import Path

CHECKS_DIR = Path(__file__).resolve().parent
OUT = CHECKS_DIR / "out"
REPO_ROOT = CHECKS_DIR.parents[2]
EXIT_TIMEOUT_SEC = 5.0
PARENT_EXIT_TIMEOUT_SEC = 8.0
WARM_RUNS = 5
CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def log(message: str) -> None:
    print(message, flush=True)


def run_defender_report(tag: str) -> dict[str, object]:
    """Снимает журнал угроз Защитника Windows; ошибка не роняет проверку."""
    script = (
        "try {"
        "$c = (Get-MpThreatDetection | Measure-Object).Count;"
        "$d = Get-MpThreatDetection | Select-Object ThreatID, InitialDetectionTime, "
        "ProcessName, Resources | ConvertTo-Json -Compress -Depth 3;"
        'Write-Output ("count=" + $c);'
        "if ($d) { Write-Output $d } else { Write-Output '[]' }"
        "} catch { Write-Output ('error: ' + $_.Exception.Message) }"
    )
    try:
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-Command", script],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return {"tag": tag, "error": repr(error)}
    (OUT / f"defender-{tag}.txt").write_text(
        f"stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}\n", encoding="utf-8"
    )
    lines = [line for line in proc.stdout.splitlines() if line.strip()]
    count_line = next((line for line in lines if line.startswith("count=")), "count=?")
    payload = ";".join(line for line in lines if not line.startswith("count="))
    return {"tag": tag, "count": count_line, "payload": payload[:2000], "rc": proc.returncode}


def freeze(dist_dir: Path, work_dir: Path) -> None:
    """Сборка минимального ядра спецификацией (то же, что будет в CI)."""
    env = dict(os.environ)
    env["SBX_FREEZE_ENTRY"] = str(CHECKS_DIR / "minimal_core.py")
    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        str(REPO_ROOT / "packaging" / "sbx-studio-core.spec"),
        "--noconfirm",
        "--clean",
        f"--distpath={dist_dir}",
        f"--workpath={work_dir}",
    ]
    log(f"[freeze] {' '.join(cmd)}")
    proc = subprocess.run(cmd, cwd=str(REPO_ROOT / "core"), env=env, check=False)
    if proc.returncode != 0:
        sys.exit(f"pyinstaller failed with rc={proc.returncode}")


def dir_stats(dist_core: Path) -> dict[str, object]:
    """Размер каталога сборки, число файлов и размер исполняемого файла."""
    total = 0
    files = 0
    for path in dist_core.rglob("*"):
        if path.is_file():
            files += 1
            total += path.stat().st_size
    exe = dist_core / "sbx-studio-core.exe"
    return {
        "dir_bytes": total,
        "dir_mb": round(total / (1024 * 1024), 1),
        "files": files,
        "exe_kb": round(exe.stat().st_size / 1024) if exe.exists() else None,
    }


def spawn_core(
    exe: Path,
    bootstrap: str,
    data_dir: Path,
    parent_pid: int | None = None,
    crash: str | None = None,
) -> subprocess.Popen:
    """Запускает замороженное ядро тем же способом, каким делает оболочка."""
    env = dict(os.environ)
    env["SBX_STUDIO_BOOTSTRAP"] = bootstrap
    env.pop("SBX_CORE_CRASH", None)
    if crash:
        env["SBX_CORE_CRASH"] = crash
    args = [
        str(exe),
        "serve",
        "--host",
        "127.0.0.1",
        "--port",
        "0",
        f"--data-dir={data_dir}",
    ]
    if parent_pid:
        args.append(f"--parent-pid={parent_pid}")
    return subprocess.Popen(
        args,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        text=True,
        encoding="utf-8",
        cwd=str(exe.parent),
        creationflags=CREATE_NO_WINDOW,
    )


def read_ready_line(handle: subprocess.Popen) -> tuple[float, dict] | None:
    """Читает строку готовности; возвращает (секунды до строки, json)."""
    started = time.perf_counter()
    line = handle.stdout.readline()
    elapsed = time.perf_counter() - started
    if not line:
        return None
    try:
        payload = json.loads(line)
    except json.JSONDecodeError:
        return None
    if payload.get("event") != "ready":
        return None
    return elapsed, payload


def wait_for(predicate, timeout: float, interval: float = 0.1) -> bool:
    """Ожидает условие с ограничением по времени."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return predicate()


def http_post(port: int, path: str, bootstrap: str | None) -> tuple[int, bytes]:
    """POST через urllib без системного прокси (как в пусковой команде)."""
    import urllib.error
    import urllib.request

    headers = {"Content-Type": "application/json"}
    if bootstrap is not None:
        headers["X-Sbx-Studio-Bootstrap"] = bootstrap
    request = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}", data=b"{}", method="POST", headers=headers
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=5) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


def ws_echo_check(port: int) -> str:
    """Подключается веб-сокетом и проверяет эхо."""
    import asyncio

    import websockets

    async def one() -> str:
        async with websockets.connect(f"ws://127.0.0.1:{port}/api/v1/events") as ws:
            await ws.send("ping")
            return str(await asyncio.wait_for(ws.recv(), timeout=5))

    try:
        return asyncio.run(one())
    except Exception as error:  # noqa: BLE001 - сводка проверки
        return f"FAILED: {error!r}"


def collect_env_checks(proc: subprocess.Popen, name: str) -> list[str]:
    """Сохраняет вывод ошибок ядра и возвращает строки проверок [ch01]."""
    stderr_text = ""
    if proc.stderr is not None:
        try:
            stderr_text = proc.stderr.read()
        except OSError:
            stderr_text = ""
    (OUT / f"stderr-{name}.txt").write_text(stderr_text, encoding="utf-8")
    return [line for line in stderr_text.splitlines() if "[ch01]" in line]


def one_functional_run(exe: Path, data_dir: Path, label: str) -> dict[str, object]:
    """Запуск с полной проверкой контракта: старт, билеты, веб-сокет, выход."""
    bootstrap = secrets.token_urlsafe(32)
    proc = spawn_core(exe, bootstrap, data_dir, parent_pid=os.getpid())
    result: dict[str, object] = {"label": label}
    try:
        ready = read_ready_line(proc)
        if ready is None:
            result["ready"] = "FAILED"
            result["env_checks"] = collect_env_checks(proc, label)
            proc.kill()
            return result
        elapsed, payload = ready
        result["ready_sec"] = round(elapsed, 3)
        port = int(payload["port"])

        result["tickets_with_bootstrap"] = http_post(port, "/api/v1/auth/tickets", bootstrap)[0]
        result["tickets_without_bootstrap"] = http_post(port, "/api/v1/auth/tickets", None)[0]
        result["ws_echo"] = ws_echo_check(port)

        # Выход по маршруту: ядро завершается не дольше 5 секунд (контракт).
        result["exit_status"] = http_post(port, "/api/v1/system/exit", bootstrap)[0]
        result["exit_within_5s"] = wait_for(lambda: proc.poll() is not None, EXIT_TIMEOUT_SEC)
        if not result["exit_within_5s"]:
            proc.kill()
    finally:
        result["env_checks"] = collect_env_checks(proc, label)
    return result


def crash_restart_check(exe: Path, data_dir: Path, crash: str | None, label: str) -> dict[str, object]:
    """Запуск с падением (окружение или принудительное завершение), затем перезапуск."""
    bootstrap = secrets.token_urlsafe(32)
    proc = spawn_core(exe, bootstrap, data_dir, crash=crash)
    ready = read_ready_line(proc)
    result: dict[str, object] = {"label": label}

    if crash is None:
        # Живое ядро принудительно завершаем — имитация падения.
        proc.kill()
        result["crash_rc"] = proc.wait(timeout=10)
    else:
        result["crash_as_expected"] = (ready is None) if crash == "before-ready" else (ready is not None)
        try:
            result["crash_rc"] = proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            result["crash_rc"] = -999

    # Перезапуск после падения тем же исполняемым файлом.
    bootstrap2 = secrets.token_urlsafe(32)
    proc2 = spawn_core(exe, bootstrap2, data_dir, parent_pid=os.getpid())
    ready2 = read_ready_line(proc2)
    result["restart_ready"] = ready2 is not None
    if ready2 is not None:
        port2 = int(ready2[1]["port"])
        result["restart_exit"] = http_post(port2, "/api/v1/system/exit", bootstrap2)[0]
        if not wait_for(lambda: proc2.poll() is not None, EXIT_TIMEOUT_SEC):
            proc2.kill()
    else:
        proc2.kill()
    return result


def parent_watch_check(exe: Path, data_dir: Path) -> dict[str, object]:
    """Ядро с --parent-pid: после смерти родителя завершается само."""
    sleeper = subprocess.Popen(
        [sys.executable, "-c", "import time; time.sleep(120)"],
        creationflags=CREATE_NO_WINDOW,
    )
    bootstrap = secrets.token_urlsafe(32)
    proc = spawn_core(exe, bootstrap, data_dir, parent_pid=sleeper.pid)
    ready = read_ready_line(proc)
    if ready is None:
        sleeper.kill()
        proc.kill()
        return {"label": "parent-watch", "ready": False, "exited_after_parent": None}
    time.sleep(0.5)
    sleeper.kill()
    exited = wait_for(lambda: proc.poll() is not None, PARENT_EXIT_TIMEOUT_SEC)
    if not exited:
        proc.kill()
    return {
        "label": "parent-watch",
        "ready": True,
        "exited_after_parent": exited,
        "core_rc": proc.returncode,
    }


def main() -> int:
    parser = argparse.ArgumentParser(prog="ch01")
    parser.add_argument("--skip-build", action="store_true")
    parser.add_argument(
        "--dist",
        default=str(REPO_ROOT / "build" / "ch01" / "dist-spec"),
        help="каталог сборки с подкаталогом sbx-studio-core",
    )
    args = parser.parse_args()

    OUT.mkdir(exist_ok=True)
    dist_dir = Path(args.dist)
    exe = dist_dir / "sbx-studio-core" / "sbx-studio-core.exe"
    if not exe.exists():
        sys.exit(f"frozen exe not found: {exe}")

    summary: dict[str, object] = {}

    defender_before = run_defender_report("before")
    summary["defender_before"] = defender_before
    log(f"[defender] before: {defender_before.get('count')}")

    if not args.skip_build:
        freeze(dist_dir, REPO_ROOT / "build" / "ch01" / "work")
    summary["size"] = dir_stats(dist_dir / "sbx-studio-core")
    log(f"[size] {summary['size']}")

    tmp_base = OUT / "data"
    if tmp_base.exists():
        shutil.rmtree(tmp_base)

    # Холодный запуск: первый после сборки (антивирус сканирует файлы).
    summary["cold"] = one_functional_run(exe, tmp_base / "cold", "cold")
    log(f"[cold] {summary['cold'].get('ready_sec')} sec")

    warm_results = []
    for index in range(WARM_RUNS):
        run = one_functional_run(exe, tmp_base / f"warm-{index}", f"warm-{index}")
        warm_results.append(run)
        log(f"[warm-{index}] {run.get('ready_sec')} sec")
    summary["warm"] = warm_results
    ready_times = [float(run["ready_sec"]) for run in warm_results if "ready_sec" in run]
    if ready_times:
        summary["warm_ready_sec"] = {
            "min": min(ready_times),
            "max": max(ready_times),
            "avg": round(sum(ready_times) / len(ready_times), 3),
        }
        log(f"[warm] {summary['warm_ready_sec']}")

    # Падение и перезапуск.
    crash_data = tmp_base / "crash"
    for crash, label in (("before-ready", "crash_env_before_ready"), ("after-ready", "crash_env_after_ready"), (None, "crash_kill")):
        summary[label] = crash_restart_check(exe, crash_data, crash, label)
        log(f"[{label}] {summary[label]}")

    # Слежка за родителем.
    summary["parent_watch"] = parent_watch_check(exe, tmp_base / "parent")
    log(f"[parent-watch] {summary['parent_watch']}")

    defender_after = run_defender_report("after")
    summary["defender_after"] = defender_after
    log(f"[defender] after: {defender_after.get('count')}")

    (OUT / "summary.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    log("[done] summary -> tools/checks/ch01_freeze/out/summary.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
