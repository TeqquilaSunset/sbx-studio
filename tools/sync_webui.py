# -*- coding: utf-8 -*-
"""Зеркалирует собранный интерфейс `web/dist` в пакет ядра `core/sbx_studio/webui`.

Только стандартная библиотека. Ядро раздаёт интерфейс из `sbx_studio/webui`;
в репозитории хранится только `__init__.py` пакета, собранные файлы не
коммитятся (см. `.gitignore`).

Запуск из корня репозитория:

    python tools/sync_webui.py            # зеркалирует (копия + удаление лишнего)
    python tools/sync_webui.py --check    # только сверка, без записи (код 1 — расходится)

Зеркало: все файлы источника попадают в приёмник, файлы приёмника, которых
нет в источнике, удаляются. `__init__.py` приёмника не трогается — это пакет
Python, а не часть сборки; `__pycache__` тоже вне зеркала — артефакты Python
может держать открытым работающее ядро. Без `web/dist` — ошибка с кодом 2:
сначала `pnpm --dir web install --frozen-lockfile && pnpm --dir web build`.
"""

from __future__ import annotations

import argparse
import filecmp
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
SOURCE = REPO_ROOT / "web" / "dist"
TARGET = REPO_ROOT / "core" / "sbx_studio" / "webui"
PROTECTED = {"__init__.py"}  # пакет ядра, не часть сборки интерфейса
IGNORED_DIRS = {"__pycache__"}  # артефакты Python в приёмнике — не часть зеркала

EXIT_OK = 0
EXIT_MISMATCH = 1
EXIT_NO_SOURCE = 2


def _ignored(relative: Path) -> bool:
    return bool(IGNORED_DIRS.intersection(relative.parts))


def relative_files(root: Path) -> set[Path]:
    """Все файлы каталога с относительными путями (POSIX-вид), кроме служебных."""
    if not root.is_dir():
        return set()
    return {
        path.relative_to(root)
        for path in root.rglob("*")
        if path.is_file() and not _ignored(path.relative_to(root))
    }


def sync(*, check_only: bool = False) -> int:
    if not SOURCE.is_dir():
        print(
            f"web interface build not found: {SOURCE}\n"
            "run first: pnpm --dir web install --frozen-lockfile && pnpm --dir web build",
            file=sys.stderr,
        )
        return EXIT_NO_SOURCE

    source_files = relative_files(SOURCE)
    target_files = relative_files(TARGET)
    copied: list[Path] = []
    deleted: list[Path] = []

    for relative in sorted(source_files):
        source = SOURCE / relative
        target = TARGET / relative
        if target.is_file() and filecmp.cmp(source, target, shallow=False):
            continue
        if check_only:
            copied.append(relative)
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(source.read_bytes())
        copied.append(relative)

    for relative in sorted(target_files - source_files):
        if relative.name in PROTECTED:
            continue
        if check_only:
            deleted.append(relative)
            continue
        (TARGET / relative).unlink()
        deleted.append(relative)

    if not check_only:
        remove_stale_directories(SOURCE, TARGET)

    action = "would copy" if check_only else "copied"
    print(
        f"{action}: {len(copied)} file(s), "
        f"{'would delete' if check_only else 'deleted'}: {len(deleted)} file(s)"
    )
    for relative in copied:
        print(f"  + {relative.as_posix()}")
    for relative in deleted:
        print(f"  - {relative.as_posix()}")
    if check_only and (copied or deleted):
        print("webui is out of date; run: python tools/sync_webui.py", file=sys.stderr)
        return EXIT_MISMATCH
    return EXIT_OK


def remove_stale_directories(source: Path, target: Path) -> None:
    """Пустые каталоги приёмника, которых нет в источнике: от самых глубоких."""
    source_dirs = {path.relative_to(source) for path in source.rglob("*") if path.is_dir()}
    target_dirs = sorted(
        (path for path in target.rglob("*") if path.is_dir()),
        key=lambda path: len(path.parts),
        reverse=True,
    )
    for directory in target_dirs:
        relative = directory.relative_to(target)
        if relative in source_dirs or _ignored(relative):
            continue
        try:
            directory.rmdir()  # удаётся, только если каталог пуст
        except OSError:
            continue


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="sync_webui", description="Зеркалирует web/dist в core/sbx_studio/webui"
    )
    parser.add_argument(
        "--check", action="store_true", help="только сверка с источником, без записи"
    )
    return sync(check_only=parser.parse_args().check)


if __name__ == "__main__":
    raise SystemExit(main())
