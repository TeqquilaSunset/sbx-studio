"""Замер старта настольного приложения до первого экрана (T-2.8.5, NFR-PERF-01).

Запускает портативное приложение (путь к exe аргументом) или исходники
(`--source`, команда `pnpm start`) в демо-режиме с временным каталогом данных,
читает метки времени оболочки `SBX-STUDIO-TS` из stderr, считает медиану и
максимум по трём холодным и пяти тёплым запускам и завершает приложение без
сирот. В каталоге данных выключается сворачивание в трей: со сворачиванием
закрытие окна не завершает приложение. Только стандартная библиотека Python.

Запуск:
    python tools/checks/app_start.py <путь к портативному exe>
    python tools/checks/app_start.py --source
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path

TS_PREFIX = "SBX-STUDIO-TS "
CORE_READY_RE = re.compile(r"core ready:\s+port=(\d+)\s+pid=(\d+)")
DEFAULT_COLD = 3
DEFAULT_WARM = 5
DEFAULT_BUDGET_S = 3.0
RUN_TIMEOUT_S = 30.0
CLOSE_TIMEOUT_S = 10.0
IS_WINDOWS = os.name == "nt"
CREATE_NO_WINDOW = 0x08000000 if IS_WINDOWS else 0

if IS_WINDOWS:
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    user32 = ctypes.WinDLL("user32", use_last_error=True)

    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    SYNCHRONIZE = 0x00100000
    WAIT_TIMEOUT = 0x102
    WM_CLOSE = 0x0010
    TH32CS_SNAPPROCESS = 0x00000002
    INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value

    class FILETIME(ctypes.Structure):
        _fields_ = [("dwLowDateTime", wintypes.DWORD), ("dwHighDateTime", wintypes.DWORD)]

    class PROCESSENTRY32W(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("cntUsage", wintypes.DWORD),
            ("th32ProcessID", wintypes.DWORD),
            ("th32DefaultHeapID", ctypes.c_size_t),
            ("th32ModuleID", wintypes.DWORD),
            ("cntThreads", wintypes.DWORD),
            ("th32ParentProcessID", wintypes.DWORD),
            ("pcPriClassBase", ctypes.c_long),
            ("dwFlags", wintypes.DWORD),
            ("szExeFile", wintypes.WCHAR * 260),
        ]

    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.GetProcessTimes.argtypes = [
        wintypes.HANDLE,
        ctypes.POINTER(FILETIME),
        ctypes.POINTER(FILETIME),
        ctypes.POINTER(FILETIME),
        ctypes.POINTER(FILETIME),
    ]
    kernel32.GetProcessTimes.restype = wintypes.BOOL
    kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.Process32FirstW.restype = wintypes.BOOL
    kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.Process32NextW.restype = wintypes.BOOL
    user32.GetWindowThreadProcessId.argtypes = [
        wintypes.HWND,
        ctypes.POINTER(wintypes.DWORD),
    ]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.IsWindowVisible.restype = wintypes.BOOL
    user32.PostMessageW.argtypes = [
        wintypes.HWND,
        wintypes.UINT,
        wintypes.WPARAM,
        wintypes.LPARAM,
    ]
    user32.PostMessageW.restype = wintypes.BOOL
    user32.EnumWindows.argtypes = [ctypes.c_void_p, wintypes.LPARAM]
    user32.EnumWindows.restype = wintypes.BOOL


def _open_process(pid: int, access: int) -> int | None:
    if not IS_WINDOWS or pid <= 0:
        return None
    handle = kernel32.OpenProcess(access, False, pid)
    return handle or None


def _close_handle(handle: int) -> None:
    if IS_WINDOWS and handle:
        kernel32.CloseHandle(handle)


def process_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if not IS_WINDOWS:
        try:
            os.kill(pid, 0)
        except OSError:
            return False
        return True
    handle = _open_process(pid, SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION)
    if not handle:
        return False
    try:
        return kernel32.WaitForSingleObject(handle, 0) == WAIT_TIMEOUT
    finally:
        _close_handle(handle)


def process_creation_unix_ms(pid: int) -> int | None:
    if not IS_WINDOWS:
        return None
    handle = _open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION)
    if not handle:
        return None
    try:
        creation = FILETIME()
        exited = FILETIME()
        kernel = FILETIME()
        user = FILETIME()
        if not kernel32.GetProcessTimes(
            handle,
            ctypes.byref(creation),
            ctypes.byref(exited),
            ctypes.byref(kernel),
            ctypes.byref(user),
        ):
            return None
        ticks = (creation.dwHighDateTime << 32) | creation.dwLowDateTime
        return ticks // 10000 - 11644473600000
    finally:
        _close_handle(handle)


def list_processes() -> list[tuple[int, int, str]]:
    """Пары (pid, parent_pid, имя) из снимка процессов Windows."""
    if not IS_WINDOWS:
        return []
    snapshot = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if not snapshot or snapshot == INVALID_HANDLE_VALUE:
        return []
    result: list[tuple[int, int, str]] = []
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
        ok = kernel32.Process32FirstW(snapshot, ctypes.byref(entry))
        while ok:
            result.append((int(entry.th32ProcessID), int(entry.th32ParentProcessID), entry.szExeFile))
            ok = kernel32.Process32NextW(snapshot, ctypes.byref(entry))
    finally:
        _close_handle(snapshot)
    return result


def parent_pid(pid: int) -> int | None:
    for child, parent, _name in list_processes():
        if child == pid:
            return parent if parent > 0 else None
    return None


def descendants(root_pid: int) -> set[int]:
    processes = list_processes()
    found: set[int] = set()
    changed = True
    while changed:
        changed = False
        for pid, parent, _name in processes:
            if pid in found or pid == root_pid:
                continue
            if parent == root_pid or parent in found:
                found.add(pid)
                changed = True
    return found


def post_close(pid: int) -> bool:
    """Отправляет WM_CLOSE видимым окнам процесса (штатное закрытие окна)."""
    if not IS_WINDOWS or pid <= 0:
        return False
    posted = False
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

    def callback(hwnd: int, _lparam: int) -> bool:
        nonlocal posted
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user32.IsWindowVisible(hwnd):
            if user32.PostMessageW(hwnd, WM_CLOSE, 0, 0):
                posted = True
        return True

    callback_ptr = callback_type(callback)
    user32.EnumWindows(ctypes.cast(callback_ptr, ctypes.c_void_p), 0)
    return posted


def taskkill_tree(pid: int, *, force: bool) -> None:
    if pid <= 0:
        return
    command = ["taskkill", "/PID", str(pid), "/T"]
    if force:
        command.append("/F")
    try:
        subprocess.run(
            command,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=15,
            creationflags=CREATE_NO_WINDOW,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        pass


def ensure_dead(pid: int | None) -> bool:
    if pid is None or pid <= 0:
        return True
    if not process_alive(pid):
        return True
    taskkill_tree(pid, force=False)
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        if not process_alive(pid):
            return True
        time.sleep(0.1)
    taskkill_tree(pid, force=True)
    time.sleep(0.3)
    return not process_alive(pid)


@dataclass
class RunResult:
    window_ms: int | None
    dom_ms: int | None
    screen_ms: int | None


class RunError(RuntimeError):
    pass


def _profile_env(profile_dir: Path) -> dict[str, str]:
    appdata = profile_dir / "appdata"
    localappdata = profile_dir / "localappdata"
    temp = profile_dir / "temp"
    for directory in (appdata, localappdata, temp):
        directory.mkdir(parents=True, exist_ok=True)
    return {
        "APPDATA": str(appdata),
        "LOCALAPPDATA": str(localappdata),
        "TEMP": str(temp),
        "TMP": str(temp),
    }


def _disable_close_to_tray(data_dir: Path) -> None:
    """Выключает в каталоге данных сворачивание в трей (FR-PRF-10).

    Со сворачиванием (включено по умолчанию с версии 0.2) закрытие окна скрывает
    его в трей, а процесс остаётся жить — замер ждёт выхода. Файл настроек не
    трогается, если он уже есть.
    """
    settings_path = data_dir / "settings.json"
    if settings_path.exists():
        return
    settings_path.write_text(json.dumps({"shell": {"closeToTray": False}}), encoding="utf-8")


def run_once(
    *,
    label: str,
    command: list[str],
    cwd: Path,
    profile_dir: Path,
    data_dir: Path,
    timeout_s: float,
) -> RunResult:
    data_dir.mkdir(parents=True, exist_ok=True)
    _disable_close_to_tray(data_dir)
    env = os.environ.copy()
    # Ядро запускается без подмены: в сборке из ресурсов, из исходников из dist.
    env.pop("SBX_STUDIO_CORE", None)
    env.pop("SBX_STUDIO_CORE_CMD", None)
    env.update(_profile_env(profile_dir))

    started_wall_ms = int(time.time() * 1000)
    try:
        proc = subprocess.Popen(
            command,
            cwd=str(cwd),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=CREATE_NO_WINDOW,
        )
    except OSError as exc:
        raise RunError(f"{label}: не удалось запустить {command[0]}: {exc}") from exc
    created_ms = process_creation_unix_ms(proc.pid) or started_wall_ms

    lock = threading.Lock()
    marks: dict[str, int] = {}
    state: dict[str, object] = {"core_pid": None, "tails": {"stdout": [], "stderr": []}}
    first_screen = threading.Event()

    def pump(stream, is_stderr: bool) -> None:
        try:
            for raw in stream:
                line = raw.rstrip("\r\n")
                key = "stderr" if is_stderr else "stdout"
                with lock:
                    tail = state["tails"][key]  # type: ignore[index]
                    tail.append(line)
                    if len(tail) > 30:
                        tail.pop(0)
                if is_stderr and line.startswith(TS_PREFIX):
                    parts = line.split()
                    if len(parts) >= 3:
                        try:
                            value = int(parts[2])
                        except ValueError:
                            continue
                        name = parts[1]
                        with lock:
                            marks.setdefault(name, value)
                        if name == "first-screen":
                            first_screen.set()
                elif not is_stderr:
                    match = CORE_READY_RE.search(line)
                    if match:
                        with lock:
                            state["core_pid"] = int(match.group(2))
        except (OSError, ValueError):
            pass

    readers = [
        threading.Thread(target=pump, args=(proc.stdout, False), daemon=True),
        threading.Thread(target=pump, args=(proc.stderr, True), daemon=True),
    ]
    for thread in readers:
        thread.start()

    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        if first_screen.wait(0.05):
            break
        if proc.poll() is not None:
            break

    with lock:
        marks_snapshot = dict(marks)
        core_pid = state["core_pid"] if isinstance(state["core_pid"], int) else None
        stdout_tail = list(state["tails"]["stdout"])  # type: ignore[index]
        stderr_tail = list(state["tails"]["stderr"])  # type: ignore[index]

    if "first-screen" not in marks_snapshot or "window-shown" not in marks_snapshot:
        if proc.poll() is None:
            taskkill_tree(proc.pid, force=True)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            taskkill_tree(proc.pid, force=True)
        ensure_dead(core_pid)
        for thread in readers:
            thread.join(timeout=1)
        details = "\n".join(stderr_tail[-12:] + stdout_tail[-8:])
        raise RunError(
            f"{label}: метки запуска не получены (код {proc.returncode})\n{details}".rstrip()
        )

    tree = descendants(proc.pid)
    if core_pid is not None:
        tree.add(core_pid)

    # Окно Electron принадлежит основному процессу: для сборки это proc.pid,
    # для pnpm start это родитель процесса ядра.
    close_target = parent_pid(core_pid) if core_pid is not None else proc.pid
    if close_target is None or close_target <= 0:
        close_target = proc.pid
    if not post_close(close_target) and close_target != proc.pid:
        post_close(proc.pid)
    forced = False
    try:
        proc.wait(timeout=CLOSE_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        forced = True
        taskkill_tree(proc.pid, force=True)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
    for thread in readers:
        thread.join(timeout=1)

    leftovers = [pid for pid in sorted(tree) if pid != proc.pid and process_alive(pid)]
    for pid in leftovers:
        taskkill_tree(pid, force=True)
    time.sleep(0.2)
    still_alive = [pid for pid in leftovers if process_alive(pid)]
    if forced:
        raise RunError(f"{label}: приложение не закрылось по WM_CLOSE за {CLOSE_TIMEOUT_S:.0f} с")
    if still_alive:
        raise RunError(f"{label}: остались процессы после выхода: {still_alive}")

    return RunResult(
        window_ms=marks_snapshot["window-shown"] - created_ms,
        dom_ms=(marks_snapshot["dom-ready"] - created_ms)
        if "dom-ready" in marks_snapshot
        else None,
        screen_ms=marks_snapshot["first-screen"] - created_ms,
    )


def print_table(title: str, results: list[RunResult]) -> None:
    print(f"\n{title} ({len(results)}):")
    print("  №  window-shown, мс  dom-ready, мс  first-screen, мс")
    for index, result in enumerate(results, start=1):
        dom = "-" if result.dom_ms is None else str(result.dom_ms)
        print(
            f"  {index:<2} {result.window_ms:>16}  {dom:>13}  {result.screen_ms:>16}"
        )


def stats_line(title: str, results: list[RunResult], field: str) -> str:
    values = [getattr(result, field) for result in results if getattr(result, field) is not None]
    if not values:
        return f"{title}: нет данных"
    median = statistics.median(values)
    return f"{title}: медиана {median:.1f} мс, макс {max(values)} мс"


def summarize(title: str, results: list[RunResult]) -> None:
    print(f"\nИтог: {title}")
    for field, caption in (
        ("window_ms", "окно показано"),
        ("dom_ms", "dom-ready"),
        ("screen_ms", "первый экран"),
    ):
        print(f"  {stats_line(caption, results, field)}")


def resolve_source_command(
    repo_root: Path, data_dir: Path
) -> tuple[list[str], Path, str]:
    desktop = repo_root / "desktop"
    if not (desktop / "out" / "main.js").is_file():
        raise RunError(
            "нет desktop/out/main.js: соберите оболочку (pnpm --dir desktop build) "
            "или передайте путь к портативному exe"
        )
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        raise RunError("pnpm не найден в PATH")
    return [pnpm, "start", "--", "--demo", "--data-dir", str(data_dir)], desktop, "исходники (pnpm start)"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Замер старта приложения sbx-studio")
    parser.add_argument("exe", nargs="?", help="путь к портативному exe приложения")
    parser.add_argument(
        "--source",
        action="store_true",
        help="замер запуска из исходников (pnpm start в desktop/)",
    )
    parser.add_argument("--cold", type=int, default=DEFAULT_COLD, help="число холодных запусков")
    parser.add_argument("--warm", type=int, default=DEFAULT_WARM, help="число тёплых запусков")
    parser.add_argument(
        "--budget",
        type=float,
        default=DEFAULT_BUDGET_S,
        help="бюджет до первого экрана, с",
    )
    args = parser.parse_args(argv)

    if args.source and args.exe:
        parser.error("укажите либо путь к exe, либо --source")
    if not args.source and not args.exe:
        parser.error("укажите путь к портативному exe или --source")
    if args.cold < 1 or args.warm < 1:
        parser.error("числа запусков должны быть положительными")

    repo_root = Path(__file__).resolve().parents[2]
    temp_root = Path(tempfile.mkdtemp(prefix="sbx-studio-start-"))
    exit_code = 0
    try:
        if args.source:
            label = "исходники (pnpm start)"
            exe_path: Path | None = None
        else:
            exe_path = Path(args.exe).resolve()
            if not exe_path.is_file():
                raise RunError(f"исполняемый файл не найден: {exe_path}")
            label = str(exe_path)

        def command_for(data_dir: Path) -> tuple[list[str], Path]:
            if args.source:
                cmd, run_cwd, _ = resolve_source_command(repo_root, data_dir)
                return cmd, run_cwd
            assert exe_path is not None
            return [str(exe_path), "--demo", "--data-dir", str(data_dir)], exe_path.parent

        print(f"Приложение: {label}")
        print(f"Демо-режим, временный каталог данных: {temp_root}")
        cold_results: list[RunResult] = []
        for index in range(1, args.cold + 1):
            run_root = temp_root / f"cold-{index}"
            run_data = run_root / "data"
            run_profile = run_root / "profile"
            run_root.mkdir(parents=True, exist_ok=True)
            cmd, run_cwd = command_for(run_data)
            result = run_once(
                label=f"холодный {index}",
                command=cmd,
                cwd=run_cwd,
                profile_dir=run_profile,
                data_dir=run_data,
                timeout_s=RUN_TIMEOUT_S,
            )
            cold_results.append(result)
            print(
                f"  холодный {index}: окно {result.window_ms} мс, "
                f"dom-ready {result.dom_ms} мс, первый экран {result.screen_ms} мс",
                flush=True,
            )

        warm_root = temp_root / "warm"
        warm_data = warm_root / "data"
        warm_profile = warm_root / "profile"
        warm_results: list[RunResult] = []
        for index in range(1, args.warm + 1):
            cmd, run_cwd = command_for(warm_data)
            result = run_once(
                label=f"тёплый {index}",
                command=cmd,
                cwd=run_cwd,
                profile_dir=warm_profile,
                data_dir=warm_data,
                timeout_s=RUN_TIMEOUT_S,
            )
            warm_results.append(result)
            print(
                f"  тёплый {index}: окно {result.window_ms} мс, "
                f"dom-ready {result.dom_ms} мс, первый экран {result.screen_ms} мс",
                flush=True,
            )

        print_table("Холодные запуски (новый каталог данных и профиля)", cold_results)
        print_table("Тёплые запуски (общий каталог данных и профиля)", warm_results)
        cold_max = max(result.screen_ms for result in cold_results if result.screen_ms is not None)
        warm_max = max(result.screen_ms for result in warm_results if result.screen_ms is not None)
        summarize("холодные", cold_results)
        summarize("тёплые", warm_results)
        overall_max = max(cold_max, warm_max)
        budget_ms = int(args.budget * 1000)
        verdict = "выполнен" if overall_max <= budget_ms else "превышен"
        print(f"\nБюджет {args.budget:g} с до первого экрана: {verdict} (макс {overall_max} мс)")
        if overall_max > budget_ms:
            exit_code = 1
    except RunError as exc:
        print(f"ошибка: {exc}", file=sys.stderr)
        exit_code = 1
    finally:
        for attempt in range(3):
            try:
                shutil.rmtree(temp_root)
                break
            except OSError:
                if attempt == 2:
                    shutil.rmtree(temp_root, ignore_errors=True)
                else:
                    time.sleep(0.3)
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
