#!/usr/bin/env python3
"""Снятие справок и версии sbx в captures/<версия>/ (CH-19).

Запуск:
    python capture_help.py --binary <sbx.exe> --out captures/0.55.2 \
        --commands commands.txt

Снимает:
    sbx --help                    -> sbx.txt
    sbx version --json            -> version--json.txt
    sbx <команда> --help          -> <команда-через-дефис>--help.txt

Для каждого вызова отдельно сохраняются stdout, stderr (если непустой) и
index.json с кодом выхода и длительностью. Личные пути заменяются на
C:\\Users\\User. Только чтение: справка и версия, stdin закрыт, stdin=DEVNULL.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

USER_REAL = None
USER_MASKED = "C:\\Users\\User"


def sanitize(data: str) -> str:
    """Заменяет настоящие пути пользователя на C:\\Users\\User."""
    global USER_REAL
    if USER_REAL is None:
        import os

        USER_REAL = Path(os.path.expanduser("~")).resolve()
    variants = [
        (str(USER_REAL), USER_MASKED),
        (str(USER_REAL).replace("\\", "/"), USER_MASKED.replace("\\", "/")),
    ]
    for real, masked in variants:
        data = data.replace(real, masked)
    return data


def slugify(cmd: str, suffix: str = "--help") -> str:
    return cmd.replace(" ", "-") + suffix


def run_one(binary: str, argv: list[str], out_dir: Path, index: list[dict]) -> None:
    env = {
        "SBX_NO_TELEMETRY": "1",
        "NO_COLOR": "1",
    }
    start = time.monotonic()
    try:
        proc = subprocess.run(
            [binary, *argv],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=30,
            env={**__import__("os").environ, **env},
            cwd=str(out_dir),
        )
        exit_code = proc.returncode
        stdout = proc.stdout.decode("utf-8", errors="replace")
        stderr = proc.stderr.decode("utf-8", errors="replace")
    except subprocess.TimeoutExpired:
        exit_code = -1
        stdout = ""
        stderr = f"TIMEOUT after 30s: sbx {' '.join(argv)}"
    duration_ms = round((time.monotonic() - start) * 1000)

    if argv == ["--help"]:
        slug = "sbx"
    elif argv == ["version", "--json"]:
        slug = "version--json"
    else:
        slug = slugify(" ".join(argv).removesuffix(" --help"))

    stdout = sanitize(stdout)
    stderr = sanitize(stderr)

    record = {
        "slug": slug,
        "argv": ["sbx", *argv],
        "exit_code": exit_code,
        "duration_ms": duration_ms,
        "stdout_file": f"{slug}.txt",
        "stderr_file": None,
        "method": "direct",
        "fallback": None,
    }

    # Запасной путь: если --help не удался (например, из-за проверки демона),
    # снимаем справку через `sbx help <команда>`, а исходный сбой сохраняем.
    if exit_code != 0 and argv not in (["--help"], ["version", "--json"]):
        tokens = argv[:-1] if argv[-1] == "--help" else argv
        fb_start = time.monotonic()
        try:
            fb = subprocess.run(
                [binary, "help", *tokens],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=30,
                env={**__import__("os").environ, **env},
                cwd=str(out_dir),
            )
        except subprocess.TimeoutExpired:
            fb = None
        fb_duration_ms = round((time.monotonic() - fb_start) * 1000)
        if fb is not None and fb.returncode == 0:
            stdout = sanitize(fb.stdout.decode("utf-8", errors="replace"))
            record["method"] = "help-fallback"
            record["fallback"] = {
                "argv": ["sbx", "help", *tokens],
                "exit_code": fb.returncode,
                "duration_ms": fb_duration_ms,
            }

    stdout_file = out_dir / f"{slug}.txt"
    stdout_file.write_text(stdout, encoding="utf-8", newline="\n")
    if stderr:
        stderr_file = out_dir / f"{slug}.err.txt"
        stderr_file.write_text(stderr, encoding="utf-8", newline="\n")
        record["stderr_file"] = stderr_file.name

    index.append(record)
    print(
        f"{slug:<50} exit={exit_code} method={record['method']} {duration_ms} ms",
        file=sys.stderr,
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--commands", required=True)
    args = parser.parse_args()

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    commands = [
        line.strip()
        for line in Path(args.commands).read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]

    index: list[dict] = []

    run_one(args.binary, ["--help"], out_dir, index)
    run_one(args.binary, ["version", "--json"], out_dir, index)
    for cmd in commands:
        run_one(args.binary, [*cmd.split(), "--help"], out_dir, index)

    (out_dir / "index.json").write_text(
        json.dumps(index, ensure_ascii=False, indent=2), encoding="utf-8", newline="\n"
    )
    print(f"captured {len(index)} invocations into {out_dir}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
