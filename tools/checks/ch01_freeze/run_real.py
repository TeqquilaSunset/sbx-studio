# -*- coding: utf-8 -*-
"""CH-01 на настоящем ядре (продолжение T-1.9.4): заморозка и замер старта.

Отличие от ``run.py``: замораживается настоящее ядро (точка входа
``core/sbx_studio/cli.py``, интерфейс в ``sbx_studio/webui`` — сборка
``web/dist`` должна существовать, см. ``tools/sync_webui.py``). Замеряется
время от создания процесса до строки готовности команды ``serve`` (холодный
запуск и пять тёплых; бюджет 2 с). Попутно проверяются пусковая команда
(``--no-browser``) и ``stop`` той же сборкой.

Запуск (из каталога ``core/``):

    uv run python ../tools/checks/ch01_freeze/run_real.py [--skip-build] [--dist ПУТЬ]

Сырые числа — ``out/summary-real.json``; выводы переносятся в ``RESULTS.md``.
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
WARM_RUNS = 5
CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def log(message: str) -> None:
    print(message, flush=True)


def freeze(dist_dir: Path, work_dir: Path) -> None:
    """Заморозка настоящего ядра — той же командой, что в задании build CI."""
    env = dict(os.environ)
    env.pop("SBX_FREEZE_ENTRY", None)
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
        "dir_mb": round(total / (1024 * 1024), 1),
        "files": files,
        "exe_mb": round(exe.stat().st_size / (1024 * 1024), 1) if exe.exists() else None,
    }


def spawn(exe: Path, args: list[str], bootstrap: str | None = None) -> subprocess.Popen:
    """Запуск замороженного исполняемого файла; строка готовности — в канале."""
    env = dict(os.environ)
    env.pop("SBX_STUDIO_BOOTSTRAP", None)
    if bootstrap:
        env["SBX_STUDIO_BOOTSTRAP"] = bootstrap
    return subprocess.Popen(
        [str(exe), *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        text=True,
        encoding="utf-8",
        creationflags=CREATE_NO_WINDOW,
    )


def read_ready(proc: subprocess.Popen) -> tuple[float, dict] | None:
    """Секунды от создания процесса до строки готовности и сама строка."""
    started = time.perf_counter()
    line = proc.stdout.readline() if proc.stdout else ""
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
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return predicate()


def exit_by_bootstrap(port: int, bootstrap: str, proc: subprocess.Popen) -> bool:
    """POST /api/v1/system/exit с пропуском запуска; True — процесс завершился."""
    import urllib.error
    import urllib.request

    request = urllib.request.Request(
        f"http://127.0.0.1:{port}/api/v1/system/exit",
        data=b"{}",
        method="POST",
        headers={"X-Sbx-Studio": "1", "X-Sbx-Studio-Bootstrap": bootstrap},
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=5) as response:
            response.read()
    except urllib.error.HTTPError as error:
        error.read()
    return wait_for(lambda: proc.poll() is not None, EXIT_TIMEOUT_SEC)


def save_stderr(proc: subprocess.Popen, name: str) -> None:
    if proc.stderr is None:
        return
    try:
        text = proc.stderr.read()
    except OSError:
        text = ""
    (OUT / f"{name}.txt").write_text(text, encoding="utf-8")


def measure_serve(exe: Path, data_dir: Path, label: str) -> dict[str, object]:
    """Холодный/тёплый запуск serve: время до строки готовности и выход по маршруту."""
    bootstrap = secrets.token_urlsafe(32)
    proc = spawn(
        exe,
        ["serve", "--host", "127.0.0.1", "--port", "0", f"--data-dir={data_dir}"],
        bootstrap=bootstrap,
    )
    result: dict[str, object] = {"label": label}
    try:
        ready = read_ready(proc)
        if ready is None:
            result["ready"] = "FAILED"
            save_stderr(proc, f"stderr-{label}")
            proc.kill()
            return result
        elapsed, payload = ready
        result["ready_sec"] = round(elapsed, 3)
        result["demo"] = payload.get("demo")
        exited = exit_by_bootstrap(int(payload["port"]), bootstrap, proc)
        result["exit_within_5s"] = exited
        if not exited:
            proc.kill()
    finally:
        save_stderr(proc, f"stderr-{label}")
    return result


def check_open_command(exe: Path, data_dir: Path) -> dict[str, object]:
    """Пусковая команда без браузера: печатает адрес с билетом, ядро работает."""
    proc = spawn(exe, ["--no-browser", f"--data-dir={data_dir}"])
    try:
        line = proc.stdout.readline() if proc.stdout else ""
        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            payload = {}
        core_log = data_dir / "run" / "core.log"
        result: dict[str, object] = {
            "open_printed_url": payload.get("url", "").startswith("http://127.0.0.1:"),
            "open_started": payload.get("started"),
            "core_log_tail": core_log.read_text(encoding="utf-8", errors="replace")[-800:]
            if core_log.exists()
            else "",
        }
        return result
    finally:
        if proc.poll() is None:
            proc.wait(timeout=READY_WAIT)


def check_stop_command(exe: Path, data_dir: Path, port: int) -> dict[str, object]:
    """``stop`` той же сборкой: ядро завершается мягко, instance.json убран."""
    proc = spawn(exe, ["stop", f"--data-dir={data_dir}"])
    line = proc.stdout.readline() if proc.stdout else ""
    try:
        payload = json.loads(line)
    except json.JSONDecodeError:
        payload = {}
    instance_file = data_dir / "run" / "instance.json"
    return {
        "stop_output": payload,
        "stop_rc": proc.wait(timeout=10),
        "instance_removed": not instance_file.exists(),
        "port": port,
    }


READY_WAIT = 20.0


def main() -> int:
    parser = argparse.ArgumentParser(prog="ch01-real")
    parser.add_argument("--skip-build", action="store_true")
    parser.add_argument(
        "--dist",
        default=str(REPO_ROOT / "build" / "ch01" / "dist-real"),
        help="каталог сборки с подкаталогом sbx-studio-core",
    )
    args = parser.parse_args()

    OUT.mkdir(exist_ok=True)
    dist_dir = Path(args.dist)
    exe = dist_dir / "sbx-studio-core" / "sbx-studio-core.exe"
    if not exe.exists() and args.skip_build:
        sys.exit(f"frozen exe not found: {exe}")

    summary: dict[str, object] = {}
    if not args.skip_build:
        freeze(dist_dir, REPO_ROOT / "build" / "ch01" / "work-real")
    summary["size"] = dir_stats(dist_dir / "sbx-studio-core")
    log(f"[size] {summary['size']}")

    tmp_base = OUT / "data-real"
    if tmp_base.exists():
        shutil.rmtree(tmp_base)
    tmp_base.mkdir(parents=True)

    # Холодный запуск: первый после сборки (антивирус сканирует файлы).
    summary["cold"] = measure_serve(exe, tmp_base / "cold", "cold")
    log(f"[cold] {summary['cold'].get('ready_sec')} sec")

    warm = []
    for index in range(WARM_RUNS):
        run = measure_serve(exe, tmp_base / f"warm-{index}", f"warm-{index}")
        warm.append(run)
        log(f"[warm-{index}] {run.get('ready_sec')} sec")
    summary["warm"] = warm
    ready_times = [float(run["ready_sec"]) for run in warm if "ready_sec" in run]
    if ready_times:
        summary["warm_ready_sec"] = {
            "min": min(ready_times),
            "max": max(ready_times),
            "avg": round(sum(ready_times) / len(ready_times), 3),
        }
        log(f"[warm] {summary['warm_ready_sec']}")

    # Пусковая команда той же сборкой: печатает адрес, ядро остаётся работать.
    open_dir = tmp_base / "open"
    summary["open"] = check_open_command(exe, open_dir)
    log(f"[open] started={summary['open'].get('open_started')} url={summary['open'].get('open_printed_url')}")

    # Остановка пусковой командой: instance.json убран, сироты не остались.
    instance = open_dir / "run" / "instance.json"
    if instance.exists():
        summary["stop"] = check_stop_command(exe, open_dir, 0)
        log(f"[stop] {summary['stop']}")
    else:
        summary["stop"] = {"skipped": "instance.json not found (open did not start the core)"}
        log("[stop] skipped — ядро пусковой командой не запустилось")

    (OUT / "summary-real.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    log("[done] summary -> tools/checks/ch01_freeze/out/summary-real.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
