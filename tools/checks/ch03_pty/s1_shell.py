"""CH-03, сценарий 1: оболочка в псевдотерминале, кодировка и перевод строки."""

from __future__ import annotations

import re
import sys
import time

import winpty

from pty_util import Session, backend_name, count_ansi, redact, strip_ansi

CMD = ["cmd.exe", "/D", "/Q", "/V:ON", "/K"]
PS = ["powershell.exe", "-NoLogo", "-NoProfile"]
CMDPROMPT = "CH03>"
PSPROMPT = "CH03> "


def start_cmd(cwd: str | None = None, backend: int | None = winpty.Backend.ConPTY) -> tuple[Session, float]:
    t0 = time.monotonic()
    s = Session(CMD, cwd=cwd, dimensions=(30, 100), backend=backend)
    if not s.wait_for(">", timeout=8):
        raise RuntimeError("cmd: приглашение не появилось: " + repr(redact(s.text()[-300:])))
    startup = time.monotonic() - t0
    mark = s.mark()
    s.write("prompt CH03$G\r")
    if not s.wait_for(CMDPROMPT, timeout=5, mark=mark):
        raise RuntimeError("cmd: не установилось приглашение: " + repr(redact(s.raw_since(mark))))
    return s, startup


def _wait_ps_ready(s: Session, timeout: float = 10.0) -> bool:
    """Отправить вычисляемый маркер и дождаться его вывода и приглашения после него."""
    mark = s.mark()
    s.write("Write-Output ('REA'+'DY_PS')\r")
    t0 = time.monotonic()
    while time.monotonic() - t0 < timeout:
        clean = strip_ansi(s.raw_since(mark))
        idx = clean.find("READY_PS")
        if idx >= 0 and PSPROMPT in clean[idx + len("READY_PS"):]:
            return True
        time.sleep(0.02)
    return False


def start_ps(cwd: str | None = None, remove_readline: bool = True) -> tuple[Session, float]:
    t0 = time.monotonic()
    s = Session(PS, cwd=cwd, dimensions=(30, 100), backend=winpty.Backend.ConPTY)
    if not s.wait_for("> ", timeout=15):
        raise RuntimeError("powershell: приглашение не появилось: " + repr(redact(s.text()[-300:])))
    startup = time.monotonic() - t0
    if remove_readline:
        s.write("Remove-Module PSReadLine -ErrorAction SilentlyContinue\r")
        time.sleep(0.3)
    s.write("function prompt { 'CH03> ' }\r")
    if not _wait_ps_ready(s):
        raise RuntimeError("powershell: не установилось приглашение: " + repr(redact(s.text()[-400:])))
    return s, startup


def run_command(s: Session, command: str, expected: str, prompt: str, timeout: float = 10.0) -> dict:
    mark = s.mark()
    t0 = time.monotonic()
    s.write(command + "\r")
    prompt_ok = s.wait_for(prompt, timeout=timeout, mark=mark, clean=True)
    elapsed = time.monotonic() - t0
    raw = s.raw_since(mark)
    clean = strip_ansi(raw)
    return {
        "elapsed": elapsed,
        "prompt_ok": prompt_ok,
        "raw": raw,
        "clean": clean,
        "expected_ok": expected in clean,
    }


def parse_codepage(clean: str) -> str | None:
    m = re.search(r"(?:кодовая страница|code page):\s*(\d+)", clean, re.IGNORECASE)
    return m.group(1) if m else None


def test_cmd() -> bool:
    print("=== Сценарий 1а: cmd.exe ===")
    ok = True
    s, startup = start_cmd()
    print(f"cmd: время до приглашения {startup:.2f} с, backend={backend_name(winpty.Backend.ConPTY)}")

    r = run_command(s, "chcp", "", CMDPROMPT)
    cp_default = parse_codepage(r["clean"])
    print(f"cmd: chcp по умолчанию -> {cp_default}")

    cmd_ru = 'set "T=Привет, мир!" & echo OUT:!T!:END'
    r = run_command(s, cmd_ru, "OUT:Привет, мир!:END", CMDPROMPT)
    print(
        f"cmd: русская строка при cp{cp_default}: вывод верный={r['expected_ok']}, "
        f"{r['elapsed']:.2f} с, байт={len(r['raw'])}, ESC-последовательностей={count_ansi(r['raw'])}"
    )
    print("  фрагмент:", redact(repr(r["clean"][-160:])))
    ok &= r["expected_ok"]

    r = run_command(s, "chcp 65001 >nul & chcp", "", CMDPROMPT)
    cp = parse_codepage(r["clean"])
    ok_cp = cp == "65001"
    r2 = run_command(s, cmd_ru, "OUT:Привет, мир!:END", CMDPROMPT)
    print(
        f"cmd: chcp 65001 (кодовая страница={cp}, смена={ok_cp}), русская строка верна={r2['expected_ok']}, "
        f"{r2['elapsed']:.2f} с"
    )
    ok &= ok_cp and r2["expected_ok"]

    r = run_command(s, "chcp 1251 >nul & chcp", "", CMDPROMPT)
    cp = parse_codepage(r["clean"])
    ok_cp = cp == "1251"
    r2 = run_command(s, cmd_ru, "OUT:Привет, мир!:END", CMDPROMPT)
    print(
        f"cmd: chcp 1251 (кодовая страница={cp}, смена={ok_cp}), русская строка верна={r2['expected_ok']}, "
        f"{r2['elapsed']:.2f} с"
    )
    ok &= ok_cp and r2["expected_ok"]

    s.write("chcp 866 >nul\r")
    time.sleep(0.2)
    mark = s.mark()
    s.write("exit\r")
    exited, dt, status = s.wait_exit(5)
    print(f"cmd: закрытие exit -> завершён={exited} за {dt:.2f} с, код возврата={status}")
    ok &= exited and status == 0
    s.close()
    return ok


def test_ps() -> bool:
    print("=== Сценарий 1б: powershell.exe (сравнение с cmd) ===")
    ok = True
    ps_ru = "$t='Привет, мир!'; Write-Output \"OUT:${t}:END\""

    s, startup = start_ps(remove_readline=False)
    r = run_command(s, ps_ru, "OUT:Привет, мир!:END", PSPROMPT)
    raw_noisy = r["raw"]
    print(
        f"powershell (PSReadLine активен): старт {startup:.2f} с, вывод верный={r['expected_ok']}, "
        f"{r['elapsed']:.2f} с, байт={len(raw_noisy)}, ESC-последовательностей={count_ansi(raw_noisy)}"
    )
    ok &= r["expected_ok"]
    s.write("exit\r")
    s.wait_exit(5)
    s.close()

    s, startup = start_ps(remove_readline=True)
    r = run_command(s, ps_ru, "OUT:Привет, мир!:END", PSPROMPT)
    raw_quiet = r["raw"]
    print(
        f"powershell (PSReadLine удалён): старт {startup:.2f} с, вывод верный={r['expected_ok']}, "
        f"{r['elapsed']:.2f} с, байт={len(raw_quiet)}, ESC-последовательностей={count_ansi(raw_quiet)}"
    )
    print("  фрагмент:", redact(repr(r["clean"][-160:])))
    ok &= r["expected_ok"]

    r = run_command(s, "chcp 65001 > $null; chcp", "", PSPROMPT)
    cp = parse_codepage(r["clean"])
    r2 = run_command(s, ps_ru, "OUT:Привет, мир!:END", PSPROMPT)
    print(f"powershell: chcp 65001={cp}, русская строка верна={r2['expected_ok']}")
    ok &= cp == "65001" and r2["expected_ok"]

    s.write("exit\r")
    exited, dt, status = s.wait_exit(5)
    print(f"powershell: закрытие exit -> завершён={exited} за {dt:.2f} с, код возврата={status}")
    ok &= exited and status == 0
    s.close()
    return ok


def test_newlines() -> bool:
    print("=== Сценарий 1в: перевод строки ввода и вывода (cmd) ===")
    ok = True
    results = {}
    for label, nl in (("CR", "\r"), ("CRLF", "\r\n"), ("LF", "\n")):
        s, _ = start_cmd()
        run_command(s, "echo PRIOR", "PRIOR", CMDPROMPT)
        mark = s.mark()
        s.write(f"echo NL_{label}{nl}")
        prompt_after = s.wait_for(CMDPROMPT, timeout=0.8, mark=mark, clean=True)
        if label == "LF":
            print(f"перевод строки LF один: команда выполнилась={prompt_after}")
            if prompt_after:
                ok = False
            else:
                # Дополняем строку CR — смотрим, дождётся ли строка завершения.
                s.write("\r")
                prompt_after_cr = s.wait_for(CMDPROMPT, timeout=2.0, mark=mark, clean=True)
                print(f"  после добавления CR: команда выполнилась={prompt_after_cr}")
            results[label] = prompt_after
        else:
            clean = s.clean_since(mark)
            executed = prompt_after and f"NL_{label}\r\n" in clean
            print(
                f"перевод строки {label}: команда выполнилась={prompt_after}, "
                f"вывод строки с CRLF={executed}, фрагмент={redact(repr(clean[-90:]))}"
            )
            ok &= bool(executed)
            results[label] = executed
        s.write("exit\r")
        s.wait_exit(3)
        s.close()
    return ok


def test_raw_encodings() -> bool:
    print("=== Сценарий 1г: кодировка сырых байтов вывода (без оболочки) ===")
    ok = True
    text = "Привет"

    # Правильный путь: программа пишет через консольный Unicode API (print).
    code_print = (
        "print('BEGIN' + ''.join(chr(c) for c in (1055,1088,1080,1074,1077,1090)) + 'END')"
    )
    s = Session([sys.executable, "-c", code_print], dimensions=(30, 100), backend=winpty.Backend.ConPTY)
    got = s.wait_for("BEGINПриветEND", timeout=4.0, clean=True)
    print(f"print() через консольный API: верный текст получен={got}")
    ok &= got
    s.wait_exit(2)
    s.close()

    for enc in ("utf-8", "cp866", "cp1251"):
        payload = (b"BEGIN" + text.encode(enc) + b"END").hex()
        code = f"import sys;sys.stdout.buffer.write(bytes.fromhex('{payload}'))"
        s = Session([sys.executable, "-c", code], dimensions=(30, 100), backend=winpty.Backend.ConPTY)
        got = s.wait_for("BEGINПриветEND", timeout=1.5)
        raw = s.text()
        print(f"сырые байты {enc}: верный текст получен={got}, длина принятого={len(raw)}, фрагмент={repr(raw[-90:])}")
        if enc == "utf-8":
            ok &= got
        else:
            # Ожидаем: неверный текст (pywinpty декодирует поток как UTF-8).
            ok &= not got
        s.wait_exit(2)
        s.close()
        err = s.reader_error()
        if err:
            print(f"  читатель после close: {err}")
    return ok


def test_cmd_winpty() -> bool:
    print("=== Сценарий 1д: cmd на backend WinPTY ===")
    s, startup = start_cmd(backend=winpty.Backend.WinPTY)
    cmd_ru = 'set "T=Привет, мир!" & echo OUT:!T!:END'
    r = run_command(s, cmd_ru, "OUT:Привет, мир!:END", CMDPROMPT)
    print(
        f"WinPTY: старт {startup:.2f} с, русская строка верна={r['expected_ok']}, "
        f"{r['elapsed']:.2f} с, байт={len(r['raw'])}, ESC-последовательностей={count_ansi(r['raw'])}"
    )
    s.write("exit\r")
    exited, dt, status = s.wait_exit(5)
    print(f"WinPTY: закрытие exit -> завершён={exited} за {dt:.2f} с, код возврата={status}")
    s.close()
    return bool(r["expected_ok"] and exited and status == 0)


def test_input_encoding() -> bool:
    print("=== Сценарий 1е: ввод русской строки ===")
    s = Session(
        [sys.executable, "-u", "-c", "s=input('NAME? '); print('GOT:'+s)"],
        dimensions=(30, 100),
        backend=winpty.Backend.ConPTY,
    )
    got_prompt = s.wait_for("NAME?", timeout=4, clean=True)
    mark = s.mark()
    s.write("Привет, мир!\r")
    got_answer = s.wait_for("GOT:Привет, мир!", timeout=4, mark=mark, clean=True)
    print(f"ввод: приглашение={got_prompt}, русская строка дошла без изменений={got_answer}")
    s.wait_exit(2)
    s.close()
    return bool(got_prompt and got_answer)


def main() -> int:
    checks = [
        test_cmd(),
        test_ps(),
        test_newlines(),
        test_raw_encodings(),
        test_cmd_winpty(),
        test_input_encoding(),
    ]
    print("ИТОГ сценария 1:", "все проверки пройдены" if all(checks) else "есть отклонения")
    return 0 if all(checks) else 1


if __name__ == "__main__":
    raise SystemExit(main())
