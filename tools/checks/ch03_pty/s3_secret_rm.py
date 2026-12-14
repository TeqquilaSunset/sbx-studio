"""CH-03, сценарий 3: удаление временного ключа выбором по номеру в псевдотерминале."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from typing import Any

import winpty

from pty_util import Session, redact, strip_ansi

PROBE_HOST = "sbxstudio-probe-ch03"
PROBE_ENV = "SBXSTUDIO_PROBE_CH03"
PROBE_PLACEHOLDER = "sbxstudio-placeholder-ch03"
PROBE_VALUE = "probe-placeholder-value"
SBX = shutil.which("sbx") or "sbx"


def sanitize(text: str) -> str:
    """Скрыть значение/маску ключа и личный каталог."""
    text = text.replace(PROBE_VALUE, "***")
    text = re.sub(r"probe-\*+[A-Za-z]*", "probe-***", text)
    return redact(text)


def run_sbx(args: list[str], *, stdin: str | None = None, timeout: float = 60.0) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [SBX, *args],
        input=stdin,
        text=True,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )


def ls_json() -> dict[str, Any]:
    r = run_sbx(["secret", "ls", "--json"])
    if r.returncode != 0:
        raise RuntimeError(f"sbx secret ls --json: код {r.returncode}: {r.stderr.strip()}")
    return json.loads(r.stdout or "{}")


def is_empty(data: dict[str, Any]) -> bool:
    return (
        not data.get("secrets")
        and not data.get("custom_secrets")
        and not data.get("shadowed_services")
        and int(data.get("env_only_count", 0)) == 0
    )


def is_probe_only(data: dict[str, Any]) -> bool:
    custom = data.get("custom_secrets") or []
    if data.get("secrets") or data.get("shadowed_services") or len(custom) != 1:
        return False
    item = custom[0]
    return (
        item.get("scope") == "global"
        and item.get("targets") == [PROBE_HOST]
        and item.get("env") == PROBE_ENV
        and item.get("placeholder") == PROBE_PLACEHOLDER
    )


def describe(data: dict[str, Any]) -> dict[str, Any]:
    """Безопасное описание списка без поля secret."""
    return {
        "secrets": len(data.get("secrets") or []),
        "custom_secrets": [
            {
                "scope": c.get("scope"),
                "targets": c.get("targets"),
                "env": c.get("env"),
                "placeholder": c.get("placeholder"),
                "header_binding": c.get("header_binding"),
            }
            for c in (data.get("custom_secrets") or [])
        ],
        "shadowed_services": len(data.get("shadowed_services") or []),
        "env_only_count": data.get("env_only_count", 0),
    }


def ensure_probe_key() -> str:
    data = ls_json()
    print("sbx secret ls --json до сценария:", json.dumps(describe(data), ensure_ascii=False))
    if is_probe_only(data):
        print("временный ключ уже создан ранее, создание не требуется")
        return "already-present"
    if not is_empty(data):
        raise RuntimeError("в списке есть чужие ключи — сценарий остановлен, ничего не меняем")
    cmd = [
        "secret",
        "set-custom",
        "--host",
        PROBE_HOST,
        "--env",
        PROBE_ENV,
        "--placeholder",
        PROBE_PLACEHOLDER,
        "--value-stdin",
    ]
    r = run_sbx(cmd, stdin=PROBE_VALUE)
    print(f"создание ключа: sbx secret set-custom ... --value-stdin -> код {r.returncode}")
    out = sanitize((r.stdout + r.stderr).strip())
    print("  вывод:", out)
    if r.returncode != 0:
        raise RuntimeError("не удалось создать временный ключ")
    data = ls_json()
    print("sbx secret ls --json после создания:", json.dumps(describe(data), ensure_ascii=False))
    if not is_probe_only(data):
        raise RuntimeError("после создания список не соответствует одному временному ключу")
    return "created"


def main() -> int:
    print("=== Сценарий 3: удаление ключа выбором по номеру ===")
    help_r = run_sbx(["secret", "rm", "--help"])
    help_lines = [line for line in help_r.stdout.splitlines() if line.strip()]
    print(f"sbx secret rm --help: код {help_r.returncode}, строк {len(help_lines)}")
    for needle in ("Choose an existing secret to remove by number", "Remove without confirmation prompt"):
        print(f"  упоминает {needle!r}: {any(needle in line for line in help_lines)}")

    mode = ensure_probe_key()

    s = Session([SBX, "secret", "rm"], dimensions=(40, 120), backend=winpty.Backend.ConPTY)
    mark = s.mark()
    got_menu = s.wait_for("Choice [", timeout=20, clean=True)
    menu = strip_ansi(s.raw_since(mark))
    print(f"интерактивный выбор показан={got_menu}")
    print("  меню:", sanitize(repr(menu)))
    if not got_menu:
        s.close()
        return 1

    choice: str | None = None
    for line in menu.splitlines():
        if PROBE_ENV in line or PROBE_PLACEHOLDER in line or PROBE_HOST in line:
            m = re.search(r"\b(\d+)\.", line)
            if m:
                choice = m.group(1)
                break
    if choice is None:
        print("не удалось определить номер своего ключа в меню")
        s.close()
        return 1
    print(f"выбран номер: {choice}")

    s.write(choice + "\r")
    mark2 = s.mark()
    got_confirm = s.wait_for("(y/N)", timeout=10, clean=True, mark=mark2)
    confirm_text = strip_ansi(s.raw_since(mark2))
    print(f"подтверждение показано={got_confirm}; фрагмент={sanitize(repr(confirm_text[-220:]))}")
    if not got_confirm:
        s.close()
        return 1

    mark3 = s.mark()
    s.write("y\r")
    exited, dt, status = s.wait_exit(15)
    final_out = strip_ansi(s.raw_since(mark3))
    print(f"после подтверждения y: завершён={exited} за {dt:.2f} с, код возврата={status}")
    print("  вывод:", sanitize(repr(final_out[-260:])))
    s.close()
    if not exited:
        return 1

    plain = run_sbx(["secret", "ls"])
    after_text = (plain.stdout + plain.stderr).strip()
    print(f"sbx secret ls (код {plain.returncode}): {redact(repr(after_text))}")
    after_json = ls_json()
    print("sbx secret ls --json после удаления:", json.dumps(describe(after_json), ensure_ascii=False))

    ok = (
        exited
        and status == 0
        and plain.returncode == 0
        and after_text == "No secrets found"
        and is_empty(after_json)
    )
    print(f"итог создания ключа: {mode}")
    print("ИТОГ сценария 3:", "ключ удалён, список пуст" if ok else "ЕСТЬ ОТКЛОНЕНИЯ")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
