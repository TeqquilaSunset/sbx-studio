# -*- coding: utf-8 -*-
"""CH-18: окружение дочерних процессов `sbx`.

Прогоняет `sbx` списком аргументов (без оболочки) с разными словарями
окружения, пишет вывод (байты) и код возврата в каталог `out/`, печатает
сводку. Только стандартная библиотека.

Запуск (Python 3.12 через uv, без проекта):

    uv run --no-project --python 3.12 python tools/checks/ch18_env/run.py

Сырой вывод (может содержать личные пути) остаётся в `out/` — каталог не
попадает в репозиторий (см. `.gitignore` в этой папке). Итог проверки —
`RESULTS.md`.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "out"
TIMEOUT = 20.0  # секунд на одну команду

# Команды матрицы сценариев (аргументы списком, без оболочки).
COMMANDS = [
    ["version", "--json"],
    ["ls"],
    ["template", "ls"],
]


def base_env() -> dict[str, str]:
    """Полное наследуемое окружение — снимок окружения процесса-родителя."""
    return dict(os.environ)


def take(base: dict[str, str], *keys: str) -> dict[str, str]:
    """Копирует из `base` переменные по списку (значения — как на машине)."""
    return {k: base[k] for k in keys if k in base}


def find_sbx() -> str:
    """Абсолютный путь к исполняемому файлу `sbx` (нужен для пустых окружений)."""
    path = shutil.which("sbx")
    if path is None:
        sys.exit("sbx не найден в PATH текущего окружения")
    return path


def run_cmd(exe: str, args: list[str], env: dict[str, str], out_dir: Path) -> dict:
    """Один запуск: записывает stdout/stderr байтами и код возврата, возвращает метаданные."""
    out_dir.mkdir(parents=True, exist_ok=True)
    tag = "-".join(a.replace("\\", "_").replace("/", "_") for a in args) or "noargs"
    started = time.monotonic()
    meta = {"rc": None, "duration_s": None, "timed_out": False}
    try:
        proc = subprocess.run(
            [exe, *args],
            env=env,
            capture_output=True,
            timeout=TIMEOUT,
            cwd=str(out_dir),
        )
        meta["rc"] = proc.returncode
        meta["duration_s"] = round(time.monotonic() - started, 3)
    except subprocess.TimeoutExpired:
        meta["timed_out"] = True
        meta["duration_s"] = round(time.monotonic() - started, 3)
        proc = None
    if proc is not None:
        (out_dir / f"{tag}.stdout").write_bytes(proc.stdout)
        (out_dir / f"{tag}.stderr").write_bytes(proc.stderr)
    (out_dir / f"{tag}.meta.json").write_text(
        json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return meta


def env_summary(env: dict[str, str]) -> str:
    """Имена переменных сценария — только имена, без значений (для печати)."""
    return ",".join(sorted(env.keys()))


def scenarios(exe: str, base: dict[str, str]) -> dict[str, dict[str, str]]:
    """Матрица окружений.

    `minimal` — минимальное рабочее окружение, найденное в ходе проверки:
    без `USERPROFILE` sbx падает при старте (panic: %userprofile% is not
    defined), без `LOCALAPPDATA` работает с предупреждениями (нет каталога
    настроек и кеша unleash). См. RESULTS.md.
    """
    systemroot = base.get("SystemRoot", r"C:\Windows")
    windir = base.get("windir", systemroot)
    comspec = base.get("ComSpec", systemroot + r"\System32\cmd.exe")
    pathext = base.get("PATHEXT", ".COM;.EXE;.BAT;.CMD")
    path_value = base.get("PATH", "")

    minimal = take(base, "USERPROFILE", "LOCALAPPDATA")

    tmp_home = OUT / "tmp-home"

    docker_group = {
        # Заведомо нерабочие/чужеродные значения: если sbx их читает — видно по поведению.
        "DOCKER_HOST": "tcp://127.0.0.1:1",
        "DOCKER_CONTEXT": "does-not-exist",
        "DOCKER_CONFIG": str(tmp_home / "docker-config"),
        "DOCKER_API_VERSION": "1.00",
        "DOCKER_TLS_VERIFY": "1",
        "DOCKER_CERT_PATH": str(tmp_home / "certs"),
        "DOCKER_DEFAULT_PLATFORM": "linux/amd64",
        "DOCKER_SANDBOXES_PROXY": "http://127.0.0.1:1",
    }

    return {
        "full": base,
        "empty": {},
        "sysroot-only": {"SystemRoot": systemroot},
        "sys-windir-comspec-pathex": {
            "SystemRoot": systemroot,
            "windir": windir,
            "ComSpec": comspec,
            "PATHEXT": pathext,
        },
        "sysroot+PATH": {"SystemRoot": systemroot, "PATH": path_value},
        "minimal": minimal,
        "minimal+PATH": {**minimal, "PATH": path_value},
        "minimal+profile": {
            **minimal,
            **take(base, "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "USERNAME", "USERDOMAIN"),
        },
        "minimal+docker": {**minimal, **docker_group},
        "minimal+proxy-upper": {
            **minimal,
            "HTTP_PROXY": "http://127.0.0.1:1",
            "HTTPS_PROXY": "http://127.0.0.1:1",
            "NO_PROXY": "localhost,127.0.0.1,::1",
        },
        "minimal+proxy-lower": {
            **minimal,
            "http_proxy": "http://127.0.0.1:1",
            "https_proxy": "http://127.0.0.1:1",
            "no_proxy": "localhost,127.0.0.1,::1",
        },
        "minimal+proxy-mixed": {
            **minimal,
            "HTTP_PROXY": "http://127.0.0.1:1",
            "https_proxy": "http://127.0.0.1:1",
            "no_proxy": "localhost,127.0.0.1,::1",
        },
        "minimal+temp": {**minimal, **take(base, "TEMP", "TMP")},
        "minimal+system-group": {
            **minimal,
            "SystemRoot": systemroot,
            "windir": windir,
            "ComSpec": comspec,
            "PATHEXT": pathext,
        },
        "minimal+sbx": {**minimal, "SBX_NO_TELEMETRY": "1"},
        "minimal+terminal": {
            **minimal,
            "TERM": "xterm-256color",
            "COLORTERM": "truecolor",
            "NO_COLOR": "1",
            "ConEmuANSI": "ON",
        },
        "minimal+locale": {**minimal, "LANG": "ru_RU.UTF-8", "LC_ALL": "ru_RU.UTF-8"},
    }


def probes(exe: str, base: dict[str, str]) -> list[tuple[str, list[str], dict[str, str]]]:
    """Дополнительные пробы: кодировка, цвет, телеметрия, настройки.

    Возвращает список (метка, аргументы, окружение).
    """
    systemroot = base.get("SystemRoot", r"C:\Windows")
    path_value = base.get("PATH", "")
    minimal = {k: base[k] for k in ("USERPROFILE", "LOCALAPPDATA") if k in base}
    tmp_home = OUT / "tmp-home"
    tmp_home.mkdir(parents=True, exist_ok=True)

    nocolor_env = {**base, "NO_COLOR": "1"}
    telemetry_off = {**base, "SBX_NO_TELEMETRY": "1"}

    probe_list = [
        # Кодировка: не-ASCII символы в тексте ошибки и в справке.
        ("enc-unknown-command", ["привет"], base),
        ("enc-unknown-flag", ["version", "--привет"], base),
        ("enc-help", ["--help"], base),
        # Цвет в канале: с NO_COLOR=1 и без него.
        ("color-full-ls", ["ls"], base),
        ("color-nocolor-ls", ["ls"], nocolor_env),
        ("color-full-template", ["template", "ls"], base),
        ("color-nocolor-template", ["template", "ls"], nocolor_env),
        # Телеметрия: отладочный журнал CLI с SBX_NO_TELEMETRY и без.
        ("telemetry-on", ["-D", "version", "--json"], base),
        ("telemetry-off", ["-D", "version", "--json"], telemetry_off),
        # Наблюдаемость SBX_NO_TELEMETRY=1: без LOCALAPPDATA движок аналитики
        # печатает WARN; с SBX_NO_TELEMETRY=1 этой строки нет.
        ("telemetry-warn-plain", ["version", "--json"], {
            "USERPROFILE": base.get("USERPROFILE", ""),
        }),
        ("telemetry-warn-disabled", ["version", "--json"], {
            "USERPROFILE": base.get("USERPROFILE", ""),
            "SBX_NO_TELEMETRY": "1",
        }),
        # Настройки при разных окружениях: читает ли CLI профиль/конфиг.
        ("settings-full", ["settings", "ls"], base),
        ("settings-full-json", ["settings", "ls", "--format", "json"], base),
        # DOCKER_SANDBOXES_* в окружении дочернего процесса: влияет ли на оценку настроек.
        ("settings-docker-env", ["settings", "ls", "--format", "json"], {
            **base,
            "DOCKER_SANDBOXES_PROXY": "http://127.0.0.1:1",
            "DOCKER_SANDBOXES_NO_PROXY": "example.com",
            "DOCKER_SANDBOXES_ALLOW_EXPERIMENTAL_FEATURES": "false",
        }),
        ("settings-minpath", ["settings", "ls"], {**minimal, "PATH": path_value}),
        ("settings-noprofile", ["settings", "ls"], {"PATH": path_value}),
        ("settings-home-tmp", ["settings", "ls"], {
            **minimal,
            "PATH": path_value,
            "HOME": str(tmp_home),
            "USERPROFILE": str(tmp_home),
            "APPDATA": str(tmp_home / "AppData" / "Roaming"),
            "LOCALAPPDATA": str(tmp_home / "AppData" / "Local"),
        }),
        # Отладочный журнал CLI: где он хранит конфиг при разных профилях.
        ("debug-minpath", ["-D", "version", "--json"], {**minimal, "PATH": path_value}),
        ("debug-home-tmp", ["-D", "version", "--json"], {
            **minimal,
            "PATH": path_value,
            "HOME": str(tmp_home),
            "USERPROFILE": str(tmp_home),
            "APPDATA": str(tmp_home / "AppData" / "Roaming"),
            "LOCALAPPDATA": str(tmp_home / "AppData" / "Local"),
        }),
    ]
    return probe_list


def main() -> None:
    exe = find_sbx()
    base = base_env()
    OUT.mkdir(parents=True, exist_ok=True)

    summary = {"sbx": exe, "timeout_s": TIMEOUT, "scenarios": {}, "probes": {}}

    for name, env in scenarios(exe, base).items():
        sdir = OUT / "scenarios" / name
        summary["scenarios"][name] = {"env_keys": env_summary(env), "commands": {}}
        for args in COMMANDS:
            meta = run_cmd(exe, args, env, sdir)
            summary["scenarios"][name]["commands"][" ".join(args)] = meta
            print(
                f"{name:24s} | {' '.join(args):14s} | rc={meta['rc']} "
                f"| {meta['duration_s']}s | timeout={meta['timed_out']}"
            )

    for label, args, env in probes(exe, base):
        pdir = OUT / "probes" / label
        meta = run_cmd(exe, args, env, pdir)
        summary["probes"][label] = {"args": args, **meta}
        print(f"probe {label:24s} | rc={meta['rc']} | {meta['duration_s']}s | timeout={meta['timed_out']}")

    (OUT / "summary.json").write_text(
        json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(f"\nГотово: {OUT / 'summary.json'}")


if __name__ == "__main__":
    main()
