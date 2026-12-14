"""CH-03, сценарий 2: вход в Docker в псевдотерминале, прерывание, размеры терминала."""

from __future__ import annotations

import os
import re
import shutil
import sys
import tempfile
import time

import winpty

from pty_util import Session, backend_name, redact, strip_ansi

DOCKER_TARGET = "127.0.0.1:1"
PROBE_CODE = (
    "import os,shutil,sys,time;"
    "sz=shutil.get_terminal_size();"
    "print('TTY=%s TERM=%r COLUMNS=%r LINES=%r INIT=%sx%s' % ("
    "sys.stdout.isatty(), os.environ.get('TERM'), os.environ.get('COLUMNS'), os.environ.get('LINES'),"
    "sz.columns, sz.lines), flush=True);"
    "time.sleep(1.0);"
    "sz=shutil.get_terminal_size();"
    "print('AFTER=%sx%s' % (sz.columns, sz.lines), flush=True)"
)


def probe_dimensions(backend: int) -> bool:
    print(f"--- размеры терминала, backend={backend_name(backend)} ---")
    s = Session([sys.executable, "-c", PROBE_CODE], dimensions=(30, 100), backend=backend)
    ok1 = s.wait_for("INIT=100x30", timeout=5, clean=True)
    clean1 = strip_ansi(s.text())
    m = re.search(r"TTY=(\w+) TERM=(\S+) COLUMNS=(\S+) LINES=(\S+) INIT=(\d+)x(\d+)", clean1)
    if m:
        print(
            f"программа видит: isatty={m.group(1)}, TERM={m.group(2)}, "
            f"COLUMNS={m.group(3)}, LINES={m.group(4)}, размер={m.group(5)}x{m.group(6)} (столбцы x строки)"
        )
    else:
        print("программа не напечатала ожидаемый отчёт:", repr(redact(clean1[-300:])))
    s.setwinsize(42, 132)
    ok2 = s.wait_for("AFTER=132x42", timeout=5, clean=True)
    winsize = s.getwinsize()
    print(
        f"после setwinsize(rows=42, cols=132): программа видит новый размер={ok2}, "
        f"getwinsize()={winsize}"
    )
    exited, dt, status = s.wait_exit(5)
    print(f"завершение пробы: завершён={exited}, код={status}")
    s.close()
    return bool(m and m.group(1) == "True" and ok1 and ok2 and winsize == (42, 132) and status == 0)


def docker_prompt_run(
    label: str,
    backend: int,
    action,
    env: dict[str, str],
    *,
    wait_for_exit: bool = True,
) -> dict:
    print(f"--- {label}, backend={backend_name(backend)} ---")
    t0 = time.monotonic()
    s = Session(
        ["docker.exe", "login", DOCKER_TARGET],
        env=env,
        dimensions=(30, 100),
        backend=backend,
    )
    got_prompt = s.wait_for("Username", timeout=12, clean=True)
    prompt_dt = time.monotonic() - t0
    prompt_clean = strip_ansi(s.text())
    print(
        f"приглашение получено={got_prompt} за {prompt_dt:.2f} с; фрагмент={redact(repr(prompt_clean[-140:]))}"
    )
    result = {"got_prompt": got_prompt, "prompt_dt": prompt_dt, "exited": False, "status": None, "alive_after": None}
    if not got_prompt:
        s.close()
        return result
    alive_after_action = action(s)
    if alive_after_action is not None:
        result["alive_after"] = alive_after_action
    if not wait_for_exit:
        tail = strip_ansi(s.raw_since(0))
        print(f"процесс жив после действия={s.isalive()}")
        print(f"  вывод: {redact(repr(tail[-260:]))}")
        s.close()
        return result
    exited, dt, status = s.wait_exit(6)
    result["exited"] = exited
    result["status"] = status
    tail = strip_ansi(s.raw_since(0))
    print(f"после действия: завершён={exited} за {dt:.2f} с, код возврата={status}")
    print(f"  вывод: {redact(repr(tail[-260:]))}")
    if not exited:
        print("  процесс не завершился за 6 с; принудительное закрытие")
    s.close()
    return result


def main() -> int:
    ok = True
    docker_path = shutil.which("docker")
    print(f"docker: {docker_path or 'не найден'}")
    if not docker_path:
        print("ИТОГ сценария 2: docker не найден")
        return 2

    config_dir = tempfile.mkdtemp(prefix="ch03-docker-")
    env = os.environ.copy()
    env["DOCKER_CONFIG"] = config_dir
    try:
        # Размеры терминала: pywinpty.PTY(cols, rows) из spawn(dimensions=(rows, cols)).
        ok &= probe_dimensions(winpty.Backend.ConPTY)
        ok &= probe_dimensions(winpty.Backend.WinPTY)

        # WinPTY: sendintr() действительно доставляет Ctrl+C.
        def winpty_ctrlc(s: Session) -> bool:
            s.sendintr()
            return s.isalive()

        r1 = docker_prompt_run("docker login + Ctrl+C (sendintr)", winpty.Backend.WinPTY, winpty_ctrlc, env)
        ok &= bool(r1["got_prompt"] and r1["exited"] and r1["status"] is not None)

        # WinPTY: контрольная проверка кода возврата при пустом вводе.
        def empty_enter(s: Session) -> bool:
            s.write("\r")
            return s.isalive()

        r2 = docker_prompt_run("docker login + пустая строка (контроль кода)", winpty.Backend.WinPTY, empty_enter, env)
        ok &= bool(r2["got_prompt"] and r2["exited"] and r2["status"] == 1)

        # ConPTY: sendintr() не доставляет Ctrl+C — процесс остаётся жив.
        def conpty_ctrlc(s: Session) -> bool:
            s.sendintr()
            time.sleep(1.5)
            alive = s.isalive()
            print(f"  ConPTY после sendintr (1.5 с): жив={alive}")
            return alive

        r3 = docker_prompt_run(
            "docker login + Ctrl+C (sendintr)",
            winpty.Backend.ConPTY,
            conpty_ctrlc,
            env,
            wait_for_exit=False,
        )
        ok &= bool(r3["got_prompt"] and r3["alive_after"] is True)

        # ConPTY: пустая строка завершает процесс с кодом 1.
        def conpty_empty_enter(s: Session) -> bool:
            s.write("\r")
            return s.isalive()

        r4 = docker_prompt_run(
            "docker login + пустая строка",
            winpty.Backend.ConPTY,
            conpty_empty_enter,
            env,
        )
        ok &= bool(r4["got_prompt"] and r4["exited"] and r4["status"] == 1)

        files = os.listdir(config_dir)
        print(f"временный DOCKER_CONFIG: файлов после попыток входа: {len(files)}")
    finally:
        shutil.rmtree(config_dir, ignore_errors=True)

    print("ИТОГ сценария 2:", "проверки пройдены" if ok else "есть отклонения")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
