"""CH-03, сценарий 4: русские пути с пробелами и путь длиннее 260 символов."""

from __future__ import annotations

import os
import shutil
import tempfile

import winpty
from winpty import PtyProcess, WinptyError

from pty_util import Session, redact
from s1_shell import CMDPROMPT, PSPROMPT, run_command, start_cmd, start_ps

EXT_PREFIX = chr(92) * 2 + "?" + chr(92)


def extended(path: str) -> str:
    if len(path) > 240 and not path.startswith(EXT_PREFIX):
        return EXT_PREFIX + path
    return path


def test_cyrillic_cmd(cwd: str) -> bool:
    print("--- русский каталог с пробелами: cmd ---")
    s, startup = start_cmd(cwd=cwd)
    ok = True
    r = run_command(s, "echo %CD%", cwd, CMDPROMPT)
    print(f"cmd старт в каталоге: {startup:.2f} с; %CD% совпал={r['expected_ok']}")

    r = run_command(s, 'set "T=Привет, мир!" & echo OUT:!T!:END', "OUT:Привет, мир!:END", CMDPROMPT)
    print(f"cmd русская строка в русском каталоге: верно={r['expected_ok']}")

    marker = "Привет файл.txt"
    r = run_command(
        s,
        f'echo Файл > "{marker}" & dir /b',
        marker,
        CMDPROMPT,
    )
    print(f"cmd файл с русским именем создан и виден в dir /b: верно={r['expected_ok']}")
    ok &= r["expected_ok"]

    s.write("exit\r")
    exited, dt, status = s.wait_exit(5)
    print(f"cmd завершение: завершён={exited}, код={status}")
    s.close()
    return bool(ok and exited and status == 0)


def test_cyrillic_ps(cwd: str) -> bool:
    print("--- русский каталог с пробелами: powershell ---")
    s, startup = start_ps(cwd=cwd, remove_readline=True)
    r = run_command(s, "Write-Output $PWD.ProviderPath", cwd, PSPROMPT)
    print(f"powershell старт в каталоге: {startup:.2f} с; путь совпал={r['expected_ok']}")
    r2 = run_command(
        s,
        "$t='Привет, мир!'; Write-Output \"OUT:${t}:END\"",
        "OUT:Привет, мир!:END",
        PSPROMPT,
    )
    print(f"powershell русская строка в русском каталоге: верно={r2['expected_ok']}")
    s.write("exit\r")
    exited, dt, status = s.wait_exit(5)
    print(f"powershell завершение: завершён={exited}, код={status}")
    s.close()
    return bool(r["expected_ok"] and r2["expected_ok"] and exited and status == 0)


def test_long_path(base: str, long_dir: str) -> bool:
    print(f"--- длинный путь: длина {len(long_dir)} символов ---")
    ok = True

    for backend, name in ((winpty.Backend.ConPTY, "ConPTY"), (winpty.Backend.WinPTY, "WinPTY")):
        try:
            p = PtyProcess.spawn(
                ["cmd.exe", "/D", "/Q", "/K"],
                cwd=long_dir,
                dimensions=(30, 120),
                backend=backend,
            )
        except WinptyError as exc:
            print(f"прямой spawn(cwd=длинный путь), {name}: ошибка {type(exc).__name__}: {exc}")
        except Exception as exc:
            print(f"прямой spawn(cwd=длинный путь), {name}: ошибка {type(exc).__name__}: {exc}")
        else:
            print(f"прямой spawn(cwd=длинный путь), {name}: неожиданно запустился")
            p.close(force=True)
            ok = False

    # Обходной путь 1: cmd запущен в коротком каталоге, затем cd /d в длинный путь.
    s, _ = start_cmd(cwd=base)
    r = run_command(s, f'cd /d "{long_dir}"', "", CMDPROMPT)
    r2 = run_command(s, "echo %CD%", long_dir, CMDPROMPT)
    r3 = run_command(s, 'set "T=Привет" & echo OUT:!T!:END', "OUT:Привет:END", CMDPROMPT)
    ok_cmd = r["prompt_ok"] and r2["expected_ok"] and r3["expected_ok"]
    print(f"cmd: cd /d в длинный путь (в коротком каталоге) -> %CD% совпал={r2['expected_ok']}, русская строка верна={r3['expected_ok']}")
    s.write("exit\r")
    exited, _dt, status = s.wait_exit(5)
    ok_cmd &= exited and status == 0
    s.close()
    ok &= ok_cmd

    # Обходной путь 2: PowerShell, Set-Location с префиксом \\?\.
    s, _ = start_ps(cwd=base, remove_readline=True)
    ext_long = EXT_PREFIX + long_dir
    r = run_command(s, f"Set-Location -LiteralPath '{ext_long}'", "", PSPROMPT)
    r2 = run_command(s, "Write-Output $PWD.ProviderPath", "long_segment_0123456789_abcdefghij", PSPROMPT)
    r3 = run_command(s, "$t='Привет'; Write-Output \"OUT:${t}:END\"", "OUT:Привет:END", PSPROMPT)
    ok_ps = r["prompt_ok"] and r2["expected_ok"] and r3["expected_ok"]
    print(f"powershell: Set-Location с \\\\?\\ -> длинный путь виден={r2['expected_ok']}, русская строка верна={r3['expected_ok']}")
    s.write("exit\r")
    exited, _dt, status = s.wait_exit(5)
    ok_ps &= exited and status == 0
    s.close()
    ok &= ok_ps
    return ok


def main() -> int:
    print("=== Сценарий 4: русские пути и длинные пути ===")
    base = tempfile.mkdtemp(prefix="ch03-path-")
    ru_dir = os.path.join(base, "Проверка путей и пробелов")
    os.mkdir(ru_dir)
    long_dir = base
    ok = False
    try:
        while len(long_dir) < 280:
            long_dir = os.path.join(long_dir, "long_segment_0123456789_abcdefghij")
            os.mkdir(long_dir)
        print(f"временный корень: {redact(base)} (длина {len(base)}); русский каталог: {redact(ru_dir)}")

        ok = True
        ok &= test_cyrillic_cmd(ru_dir)
        ok &= test_cyrillic_ps(ru_dir)
        ok &= test_long_path(base, long_dir)
    finally:
        ext_base = extended(base)
        try:
            shutil.rmtree(ext_base)
        except Exception as exc:
            print(f"ошибка очистки {redact(ext_base)}: {type(exc).__name__}: {exc}")
        print(f"очистка временного корня: существует после удаления={os.path.exists(base)}")
    print("ИТОГ сценария 4:", "проверки пройдены" if ok else "есть отклонения")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
