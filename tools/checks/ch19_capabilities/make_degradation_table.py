#!/usr/bin/env python3
"""Генерация таблицы деградации в RESULTS.md (CH-19).

Читает commands.txt и index.json обеих версий, заполняет строки таблицы по
заполнителю @@TABLE@@ в RESULTS.md. Стандартная библиотека.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent

NOTES = {
    "kit add": "устаревает с 0.56.0 (заметка к выпуску); в 0.55.2 работает",
    "mcp add": "флаг --sandbox-identity-headers с 0.56.0 (заметка к выпуску)",
    "rm": "описание про сохранение томов изменено в 0.56.0",
    "volume ls": "флаг --sandbox с 0.56.0 (заметка к выпуску)",
    "volume rm": "несколько имён (NAME [NAME...]) с 0.56.0",
}

FB_NOTE = "справка в 0.55.2 снята через `sbx help` (--help требует демон)"


def present(entry: dict) -> bool:
    return entry["exit_code"] == 0 or entry.get("method") == "help-fallback"


def main() -> int:
    old_idx = {
        e["slug"]: e
        for e in json.loads(
            (HERE / "captures" / "0.55.2" / "index.json").read_text(encoding="utf-8")
        )
    }
    new_idx = {
        e["slug"]: e
        for e in json.loads(
            (HERE / "captures" / "0.56.0" / "index.json").read_text(encoding="utf-8")
        )
    }
    commands = [
        line.strip()
        for line in (HERE / "commands.txt").read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]

    rows: list[str] = []
    for cmd in commands:
        slug = cmd.replace(" ", "-") + "--help"
        if slug not in old_idx or slug not in new_idx:
            print(f"нет снятия: {cmd}", file=sys.stderr)
            return 1
        old, new = old_idx[slug], new_idx[slug]
        if cmd.startswith("schedule "):
            version = "скрытой есть в 0.55.2; видима с 0.56.0"
        elif cmd == "kit add":
            version = "есть в 0.55.2; устаревает с 0.56.0"
        elif cmd in ("mcp add", "volume ls", "volume rm"):
            version = "есть в 0.55.2; изменение — с 0.56.0"
        elif cmd == "rm":
            version = "есть в 0.55.2; изменение описания — с 0.56.0"
        else:
            version = "неизвестно (не позже 0.55.2)"
        note = NOTES.get(cmd, "")
        if old.get("method") == "help-fallback":
            note = (note + " " if note else "") + FB_NOTE
        rows.append(
            f"| `sbx {cmd}` | {'есть' if present(old) else 'нет'} "
            f"| {'есть' if present(new) else 'нет'} | {version} | {note} |"
        )
    table = "\n".join(rows)

    results = HERE / "RESULTS.md"
    text = results.read_text(encoding="utf-8")
    if "@@TABLE@@" not in text:
        print("нет заполнителя @@TABLE@@", file=sys.stderr)
        return 1
    text = text.replace("@@TABLE@@", table)
    results.write_text(text, encoding="utf-8", newline="\n")
    print(f"вставлено строк: {len(rows)}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
