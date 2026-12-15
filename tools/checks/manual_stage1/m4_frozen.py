# -*- coding: utf-8 -*-
"""M-4: замороженное ядро — старт до строки готовности, размеры, остановка, чистый профиль.

Собранная заморозка (PyInstaller, режим с каталогом) проверяется так:

1. Первый запуск после сборки (холодный) и 5 тёплых: время до строки
   готовности ``{"event":"ready",...}`` (бюджет 2 с), выход по ``stop``
   (предел 5 с), отсутствие оставшихся процессов.
2. Размеры каталога сборки и исполняемого файла.
3. Имитация чистого профиля (G2-8): ``USERPROFILE``/``HOME``/``LOCALAPPDATA``/
   ``APPDATA`` — свежие пустые каталоги, ``PATH`` — только ``C:\\Windows\\System32``,
   переменные ``SBX_*`` сняты. Запуск ``sbx-studio-core.exe --demo --no-browser``
   без ``--data-dir``: ядро создаёт каталог данных внутри перенаправленного
   профиля, ``status`` — ``running``, обмен билета даёт сеанс, ``GET /``
   отдаёт интерфейс (не 503 ``system.ui_missing``), демо-библиотека создана,
   ``stop`` работает. Настоящая чистая учётная запись Windows не
   использовалась — это имитация.

Запуск из корня репозитория (пути — аргументами):

    uv run --no-project --python 3.12 python tools/checks/manual_stage1/m4_frozen.py \
        <путь к sbx-studio-core.exe> <рабочий каталог временный>

Значения ключей и билеты в вывод не попадают.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

WARM_RUNS = 5
READY_BUDGET_SEC = 2.0
STOP_LIMIT_SEC = 5.0


def http(url: str, *, method: str = "GET", data: bytes | None = None,
         headers: dict[str, str] | None = None, timeout: float = 5.0) -> tuple[int, bytes, dict[str, str]]:
    request = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as response:
            return response.status, response.read(), dict(response.headers)
    except urllib.error.HTTPError as error:
        return error.code, error.read(), dict(error.headers)


def header_of(headers: dict[str, str], name: str) -> str:
    """Заголовок без учёта регистра: set-cookie отдаётся в нижнем регистре."""
    for key, value in headers.items():
        if key.lower() == name.lower():
            return value
    return ""


def wait_ready(proc: subprocess.Popen[bytes], deadline: float) -> tuple[dict[str, object], float]:
    """Читает стандартный вывод до строки готовности; возвращает её и время."""
    started = time.monotonic()
    while time.monotonic() < deadline:
        line = proc.stdout.readline()
        if not line:
            if proc.poll() is not None:
                raise RuntimeError(f"core exited early with code {proc.returncode}")
            continue
        text = line.decode("utf-8", errors="replace").strip()
        if text.startswith("{") and '"ready"' in text:
            payload = json.loads(text)
            if payload.get("event") == "ready":
                return payload, time.monotonic() - started
    proc.kill()
    raise RuntimeError("ready line did not arrive within budget")


def no_processes_left(exe_dir: Path, data_dirs: list[Path]) -> list[str]:
    """Имена процессов из каталога сборки, которые ещё живы (по имени exe)."""
    leftovers: list[str] = []
    exe_name = "sbx-studio-core"
    out = subprocess.run(
        ["tasklist", "/FI", f"IMAGENAME eq {exe_name}.exe", "/FO", "CSV", "/NH"],
        capture_output=True, check=False,
    )
    text = out.stdout.decode("utf-8", errors="replace")
    for row in text.splitlines():
        if row.startswith(f'"{exe_name}.exe"'):
            leftovers.append(row)
    _ = exe_dir, data_dirs
    return leftovers


def dir_size(path: Path) -> tuple[int, int]:
    total = 0
    count = 0
    for item in path.rglob("*"):
        if item.is_file():
            total += item.stat().st_size
            count += 1
    return total, count


def run_serve(exe: Path, data_dir: Path, env: dict[str, str], label: str,
              results: list[str]) -> dict[str, object]:
    if data_dir.exists():
        shutil.rmtree(data_dir)
    proc = subprocess.Popen(
        [str(exe), "serve", "--demo", "--data-dir", str(data_dir), "--port", "0"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env,
    )
    try:
        ready, elapsed = wait_ready(proc, time.monotonic() + 30.0)
    except RuntimeError:
        err = proc.stderr.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"{label}: {err[-500:]}") from None
    within = "в бюджете" if elapsed <= READY_BUDGET_SEC else "СВЕРХ БЮДЖЕТА"
    results.append(f"{label}: {elapsed:.2f} с (бюджет {READY_BUDGET_SEC} с) — {within}")
    return ready


def stop_core(exe: Path, data_dir: Path, env: dict[str, str], results: list[str]) -> None:
    started = time.monotonic()
    out = subprocess.run(
        [str(exe), "stop", "--data-dir", str(data_dir)],
        capture_output=True, text=True, env=env, timeout=30.0, check=False,
    )
    elapsed = time.monotonic() - started
    payload = {}
    try:
        payload = json.loads(out.stdout)
    except ValueError:
        pass
    stopped = bool(payload.get("stopped"))
    within = "в пределах" if elapsed <= STOP_LIMIT_SEC else "СВЕРХ ПРЕДЕЛА"
    results.append(f"stop: {elapsed:.2f} с, stopped={stopped} (предел {STOP_LIMIT_SEC} с) — {within}")


def part_sizes(exe: Path, results: list[str]) -> None:
    total, count = dir_size(exe.parent)
    exe_size = exe.stat().st_size
    results.append(
        f"размеры: каталог сборки {total / 1024 / 1024:.1f} МБ ({count} файлов), "
        f"exe {exe_size / 1024 / 1024:.1f} МБ"
    )


def part_clean_profile(exe: Path, work: Path, results: list[str]) -> None:
    """Имитация чистого профиля: перенаправленные каталоги, минимальный PATH."""
    profile = work / "clean-profile"
    for name in ("home", "profile", "localappdata", "appdata", "temp"):
        (profile / name).mkdir(parents=True, exist_ok=True)
    (profile / "home" / ".sbx-studio").mkdir(parents=True, exist_ok=True)
    env = {
        "SYSTEMROOT": os.environ.get("SYSTEMROOT", r"C:\Windows"),
        "COMSPEC": os.environ.get("COMSPEC", r"C:\Windows\System32\cmd.exe"),
        "PATH": r"C:\Windows\System32",
        "USERPROFILE": str(profile / "profile"),
        "HOME": str(profile / "home"),
        "LOCALAPPDATA": str(profile / "localappdata"),
        "APPDATA": str(profile / "appdata"),
        "TEMP": str(profile / "temp"),
        "TMP": str(profile / "temp"),
    }
    redirected_data = profile / "localappdata" / "sbx-studio"

    # Запуск пусковой команды: без --data-dir, ядро уходит в перенаправленный профиль.
    proc = subprocess.Popen(
        [str(exe), "--demo", "--no-browser"],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env,
    )
    try:
        out_lines: list[bytes] = []
        deadline = time.monotonic() + 30.0
        while time.monotonic() < deadline:
            line = proc.stdout.readline()
            if not line:
                if proc.poll() is not None:
                    break
                continue
            out_lines.append(line)
            if b'"url"' in line:
                break
        payload = json.loads(out_lines[-1].decode("utf-8", errors="replace"))
    finally:
        if proc.poll() is None:
            proc.wait(timeout=30)
    url: str = payload["url"]
    port = int(payload["port"])
    started_flag = bool(payload["started"])
    results.append(f"чистый профиль: ядро запущено (started={started_flag}, порт {port})")

    if not (redirected_data / "run" / "instance.json").is_file():
        results.append("чистый профиль: НЕТ run/instance.json в перенаправленном профиле")
    else:
        results.append("чистый профиль: каталог данных создан в перенаправленном профиле")

    # status — running
    out = subprocess.run(
        [str(exe), "status"], capture_output=True, text=True, env=env, timeout=15.0, check=False
    )
    status = json.loads(out.stdout)
    results.append(f"чистый профиль: status running={status.get('running')}")

    # Обмен билета на сеанс; POST меняет состояние — нужен X-Sbx-Studio: 1 (10.4.2);
    # так делает и интерфейс (предусловие проверено отдельно).
    ticket = url.split("#t=", 1)[1] if "#t=" in url else ""
    code, body, headers = http(
        f"http://127.0.0.1:{port}/api/v1/auth/session",
        method="POST",
        data=json.dumps({"ticket": ticket}).encode(),
        headers={
            "Content-Type": "application/json",
            "Host": f"127.0.0.1:{port}",
            "X-Sbx-Studio": "1",
        },
    )
    exchange_ok = code == 204
    if not exchange_ok:
        results.append(f"чистый профиль: обмен билета НЕ удался (код {code})")
    cookie = header_of(headers, "Set-Cookie").split(";", 1)[0] if exchange_ok else ""
    code, body, headers = http(
        f"http://127.0.0.1:{port}/",
        headers={"Cookie": cookie, "Host": f"127.0.0.1:{port}"} if cookie else None,
    )
    is_html = b"<!doctype html" in body[:200].lower() or b"<html" in body[:500].lower()
    csp = header_of(headers, "Content-Security-Policy")
    results.append(
        f"чистый профиль: GET / — код {code}, html={is_html}, "
        f"503 ui_missing={'нет' if code != 503 else 'ДА'}, CSP={'есть' if csp else 'НЕТ'}"
    )
    demo_manifest = redirected_data / "demo-library" / "library.yaml"
    results.append(
        "чистый профиль: демо-библиотека создана" if demo_manifest.is_file()
        else "чистый профиль: демо-библиотека НЕ создана"
    )

    stop_core(exe, redirected_data, env, results)


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    exe = Path(sys.argv[1]).resolve()
    work = Path(sys.argv[2]).resolve()
    work.mkdir(parents=True, exist_ok=True)
    results: list[str] = []

    env = os.environ.copy()
    for key in [name for name in env if name.startswith("SBX_")]:
        del env[key]

    # 1. Холодный и тёплые запуски
    for index in range(WARM_RUNS + 1):
        data_dir = work / f"data-{index}"
        label = "холодный запуск" if index == 0 else f"тёплый запуск {index}"
        ready = run_serve(exe, data_dir, env, label, results)
        if index == 0:
            results.append(
                f"строка готовности: версия {ready.get('version')}, "
                f"demo={ready.get('demo')}, pid записан"
            )
        stop_core(exe, data_dir, env, results)

    leftovers = no_processes_left(exe, [work / f"data-{i}" for i in range(WARM_RUNS + 1)])
    results.append(
        "осталось процессов: нет" if not leftovers else f"ОСТАЛИСЬ ПРОЦЕССЫ: {leftovers[:3]}"
    )

    # 2. Размеры
    part_sizes(exe, results)

    # 3. Имитация чистого профиля
    part_clean_profile(exe, work, results)
    leftovers = no_processes_left(exe, [])
    results.append(
        "после чистого профиля процессов не осталось" if not leftovers
        else f"ПОСЛЕ ЧИСТОГО ПРОФИЛЯ ОСТАЛИСЬ ПРОЦЕССЫ: {leftovers[:3]}"
    )

    print("=== M-4: замороженное ядро ===")
    for row in results:
        print(row)
    markers = (
        "СВЕРХ", "ОСТАЛИСЬ", "НЕ удался", "НЕ создана",
        "ui_missing=ДА", "CSP=НЕТ", "running=False", "stopped=False",
        "НЕТ run/instance",
    )
    failed = any(marker in row for row in results for marker in markers)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
