# -*- coding: utf-8 -*-
"""Проверка состава замороженного ядра (10.13): вспомогательные exe pywinpty.

PyInstaller собирает ``_winpty.*.pyd`` и его DLL, но не ``winpty-agent.exe`` и
``OpenConsole.exe``: их библиотека запускает из каталога пакета в рантайме.
Без ``winpty-agent.exe`` backend WinPTY (10.5.5) падает ``WinptyError`` —
любая ``PtySession`` в замороженном ядре (вход в Docker, терминал, OAuth,
MCP) не открывается. Спецификация кладёт exe через
``collect_data_files("winpty", includes=["*.exe"])``.

Запуск (шаг задания build конвейера):

    python tools/check_frozen_core.py dist/core/sbx-studio-core
"""

from __future__ import annotations

import argparse
import io
import sys
from pathlib import Path

#: Файлы pywinpty, без которых замороженное ядро не запускает сессию.
REQUIRED_FILES = (
    "winpty/winpty-agent.exe",  # backend WinPTY — все PtySession ядра
    "winpty/OpenConsole.exe",  # backend ConPTY
    "winpty/winpty.dll",
    "winpty/conpty.dll",
)


def missing_files(root: Path) -> list[str]:
    """Отсутствующие или пустые файлы pywinpty относительно корня сборки."""
    internal = root / "_internal"
    missing: list[str] = []
    for relative in REQUIRED_FILES:
        path = internal / relative
        if not path.is_file() or path.stat().st_size == 0:
            missing.append(f"_internal/{relative}")
    pyd_files = list((internal / "winpty").glob("_winpty*.pyd"))
    if not any(path.is_file() and path.stat().st_size > 0 for path in pyd_files):
        missing.append("_internal/winpty/_winpty*.pyd")
    return missing


def use_utf8_streams() -> None:
    """Стандартные потоки — в UTF-8 с заменой непереводимого.

    На машине, где стандартный поток в однобайтовой кодировке (задание build
    конвейера GitHub на Windows — cp1252), кириллица итогового сообщения роняла
    проверку уже после успешной сборки и сверки состава.
    """
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper):
            stream.reconfigure(encoding="utf-8", errors="replace")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Проверка состава замороженного ядра")
    parser.add_argument("root", help="каталог сборки dist/core/sbx-studio-core")
    args = parser.parse_args(argv)
    use_utf8_streams()
    root = Path(args.root)
    if not root.is_dir():
        print(f"нет каталога сборки: {root}", file=sys.stderr)
        return 1
    missing = missing_files(root)
    if missing:
        print("в замороженном ядре нет файлов pywinpty:", file=sys.stderr)
        for item in missing:
            print(f"  - {item}", file=sys.stderr)
        print(
            'проверьте packaging/sbx-studio-core.spec: collect_data_files("winpty", includes=["*.exe"])',
            file=sys.stderr,
        )
        return 1
    print(f"состав замороженного ядра в порядке: {root}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
