"""Проверка CH-13: хранилище учётных данных ОС (keyring) для FR-PRF-06.

Проверяет запись, чтение и удаление пароля-заглушки через ``keyring``
(служба ``sbx-studio-check``, ключ ``ch13-probe``) в рабочем окружении и
в замороженном PyInstaller виде (режим с каталогом, скрытые импорты
``keyring.backends.Windows`` и ``win32cred``). Отдельно проверяет поведение
при отсутствии хранилища — подменяет бэкенд на ``keyring.backends.fail``.

Запуск из корня дерева:

    uv run --project core python tools/checks/ch13_keyring/run.py

Служебный режим ``--worker`` выполняет только пробу и печатает JSON — его
же запускает замороженный исполняемый файл. Каталог сборки — во временном
каталоге системы, в репозиторий не попадает; после прогона удаляется
(если не задан ``--keep-temp``).
"""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import keyring
from keyring.backends import fail as fail_backend

SERVICE = "sbx-studio-check"
KEY = "ch13-probe"
VALUE = "ch13-probe-value"
ITERATIONS = 3
PROBE_NAME = "ch13-keyring-probe"
REPO_ROOT = Path(__file__).resolve().parents[3]
CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def elapsed_ms(started: float) -> float:
    """Миллисекунды от отметки perf_counter."""
    return round((time.perf_counter() - started) * 1000, 3)


def backend_name(backend: object) -> str:
    """Полное имя класса бэкенда для отчёта."""
    cls = type(backend)
    return f"{cls.__module__}.{cls.__name__}"


def cmdkey_check() -> dict[str, object]:
    """Видна ли запись в хранилище учётных данных Windows."""
    command = "cmdkey /list | findstr sbx-studio-check"
    comspec = os.environ.get("COMSPEC", "cmd.exe")
    proc = subprocess.run(
        [comspec, "/c", command],
        capture_output=True,
        timeout=30,
        check=False,
    )
    present = proc.returncode == 0
    entry = ""
    if present:
        match = re.search(rb"LegacyGeneric:target=[^\r\n]+", proc.stdout)
        if match:
            entry = match.group(0).decode("ascii", errors="replace").strip()
    return {"present": present, "returncode": proc.returncode, "entry": entry}


def remove_if_present() -> None:
    """Убирает след пробы перед началом и после ошибок."""
    with contextlib.suppress(keyring.errors.PasswordDeleteError, keyring.errors.NoKeyringError):
        keyring.delete_password(SERVICE, KEY)


def no_store_probe() -> dict[str, object]:
    """Что происходит с операциями, когда бэкенд без хранилища."""
    original = keyring.get_keyring()
    result: dict[str, object] = {}
    try:
        keyring.set_keyring(fail_backend.Keyring())
        result["backend"] = backend_name(keyring.get_keyring())
        operations = {
            "set": lambda: keyring.set_password(SERVICE, KEY, VALUE),
            "get": lambda: keyring.get_password(SERVICE, KEY),
            "delete": lambda: keyring.delete_password(SERVICE, KEY),
        }
        for name, operation in operations.items():
            try:
                returned = operation()
                result[name] = {"raised": None, "returned": repr(returned)}
            except Exception as error:
                result[name] = {
                    "exception": f"{type(error).__module__}.{type(error).__name__}",
                    "message": str(error),
                }
    finally:
        keyring.set_keyring(original)
    result["restored_backend"] = backend_name(keyring.get_keyring())
    return result


def run_probe() -> dict[str, object]:
    """Полная проба хранилища: запись, чтение, удаление, cmdkey, без хранилища."""
    backend = keyring.get_keyring()
    remove_if_present()
    iterations: list[dict[str, object]] = []

    try:
        for index in range(ITERATIONS):
            last = index == ITERATIONS - 1

            started = time.perf_counter()
            keyring.set_password(SERVICE, KEY, VALUE)
            write_ms = elapsed_ms(started)

            started = time.perf_counter()
            read_value = keyring.get_password(SERVICE, KEY)
            read_ms = elapsed_ms(started)
            matches = read_value == VALUE

            iteration: dict[str, object] = {
                "write_ms": write_ms,
                "read_ms": read_ms,
                "matches": matches,
            }
            if last:
                iteration["cmdkey_before_delete"] = cmdkey_check()

            started = time.perf_counter()
            keyring.delete_password(SERVICE, KEY)
            delete_ms = elapsed_ms(started)

            started = time.perf_counter()
            after_delete = keyring.get_password(SERVICE, KEY)
            read_after_delete_ms = elapsed_ms(started)

            iteration.update(
                {
                    "delete_ms": delete_ms,
                    "read_after_delete_ms": read_after_delete_ms,
                    "empty_after_delete": after_delete is None,
                }
            )
            if last:
                iteration["cmdkey_after_delete"] = cmdkey_check()
            iterations.append(iteration)

        delete_absent: dict[str, object]
        try:
            keyring.delete_password(SERVICE, KEY)
            delete_absent = {"raised": None}
        except Exception as error:
            delete_absent = {
                "exception": f"{type(error).__module__}.{type(error).__name__}"
            }
    finally:
        remove_if_present()

    def timing(field: str) -> dict[str, float]:
        values = [float(item[field]) for item in iterations]
        return {
            "min": min(values),
            "avg": round(sum(values) / len(values), 3),
            "max": max(values),
        }

    return {
        "service": SERVICE,
        "key": KEY,
        "backend": backend_name(backend),
        "iterations": iterations,
        "timing_ms": {
            "write": timing("write_ms"),
            "read": timing("read_ms"),
            "delete": timing("delete_ms"),
            "read_after_delete": timing("read_after_delete_ms"),
        },
        "delete_absent": delete_absent,
        "no_store": no_store_probe(),
    }


def dir_stats(dist_core: Path) -> dict[str, object]:
    """Размер каталога сборки, число файлов и размер исполняемого файла."""
    total = 0
    files = 0
    for path in dist_core.rglob("*"):
        if path.is_file():
            files += 1
            total += path.stat().st_size
    exe = dist_core / f"{PROBE_NAME}.exe"
    return {
        "dir_bytes": total,
        "dir_mb": round(total / (1024 * 1024), 1),
        "files": files,
        "exe_mb": round(exe.stat().st_size / (1024 * 1024), 1) if exe.exists() else None,
    }


def write_spec(spec_path: Path, entry_script: Path) -> None:
    """Спецификация PyInstaller: режим с каталогом, как у ядра (10.13)."""
    spec_text = f'''# -*- mode: python ; coding: utf-8 -*-
"""Спецификация CH-13: маленькая проба keyring, режим с каталогом."""

from pathlib import Path

entry_script = {str(entry_script)!r}
assert Path(entry_script).is_file()

hiddenimports = [
    "keyring.backends.Windows",
    "win32cred",
]

a = Analysis(
    [entry_script],
    hiddenimports=hiddenimports,
    datas=[],
    excludes=["tkinter"],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="{PROBE_NAME}",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="{PROBE_NAME}",
)
'''
    spec_path.write_text(spec_text, encoding="utf-8")


def run_frozen_probe(keep_temp: bool) -> dict[str, object]:
    """Сборка маленькой пробы PyInstaller и запуск замороженного exe."""
    import importlib.metadata

    temp_dir = Path(tempfile.mkdtemp(prefix="ch13-keyring-"))
    dist_dir = temp_dir / "dist"
    work_dir = temp_dir / "build"
    spec_path = temp_dir / f"{PROBE_NAME}.spec"
    entry_script = Path(__file__).resolve()
    result: dict[str, object] = {}
    try:
        write_spec(spec_path, entry_script)
        env = dict(os.environ)
        env.pop("SBX_FREEZE_ENTRY", None)
        command = [
            sys.executable,
            "-m",
            "PyInstaller",
            str(spec_path),
            "--noconfirm",
            "--clean",
            f"--distpath={dist_dir}",
            f"--workpath={work_dir}",
        ]
        build = subprocess.run(
            command,
            cwd=str(REPO_ROOT / "core"),
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
        if build.returncode != 0:
            tail = "\n".join((build.stdout + "\n" + build.stderr).splitlines()[-20:])
            raise RuntimeError(f"PyInstaller rc={build.returncode}:\n{tail}")

        dist_core = dist_dir / PROBE_NAME
        exe = dist_core / f"{PROBE_NAME}.exe"
        result["pyinstaller_version"] = importlib.metadata.version("pyinstaller")
        result["size"] = dir_stats(dist_core)

        started = time.perf_counter()
        run = subprocess.run(
            [str(exe), "--worker"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
            creationflags=CREATE_NO_WINDOW,
            check=False,
        )
        result["start_sec"] = round(time.perf_counter() - started, 3)
        result["returncode"] = run.returncode
        if run.returncode != 0:
            result["stderr_tail"] = "\n".join(run.stderr.splitlines()[-10:])
        else:
            result["probe"] = json.loads(run.stdout.strip())
        return result
    finally:
        if keep_temp:
            print(f"[temp] каталог оставлен: {temp_dir}", flush=True)
        else:
            shutil.rmtree(temp_dir, ignore_errors=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="ch13-keyring")
    parser.add_argument(
        "--worker",
        action="store_true",
        help="только проба keyring и JSON в stdout (режим замороженного exe)",
    )
    parser.add_argument("--skip-frozen", action="store_true", help="не собирать замороженную пробу")
    parser.add_argument(
        "--keep-temp", action="store_true", help="не удалять временный каталог сборки"
    )
    args = parser.parse_args(argv)

    if args.worker:
        print(json.dumps(run_probe(), ensure_ascii=False, indent=2))
        return 0

    summary: dict[str, object] = {"working": run_probe()}
    if not args.skip_frozen:
        summary["frozen"] = run_frozen_probe(args.keep_temp)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
