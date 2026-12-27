# -*- mode: python ; coding: utf-8 -*-
"""Спецификация PyInstaller для ядра sbx-studio (10.13, проверка CH-01).

Режим с каталогом: исполняемый файл ``sbx-studio-core.exe`` и библиотеки
рядом. По умолчанию замораживается настоящее ядро — точка входа
``core/sbx_studio/cli.py``; собранный интерфейс ``web/dist`` укладывается в
``sbx_studio/webui`` (ядро раздаёт его статикой).

Для проверки CH-01 переменная окружения ``SBX_FREEZE_ENTRY`` указывает путь
к сценарию минимального ядра — тогда интерфейс не укладывается:

    SBX_FREEZE_ENTRY=tools/checks/ch01_freeze/minimal_core.py

Запуск (из каталога ``core/``):

    uv run python -m PyInstaller ../packaging/sbx-studio-core.spec \
        --noconfirm --distpath ../dist/core --workpath ../build/pyinstaller
"""

import os
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files

spec_dir = Path(SPECPATH).resolve()  # каталог packaging/, задаётся PyInstaller
repo_root = spec_dir.parent

entry_override = os.environ.get("SBX_FREEZE_ENTRY")
minimal_mode = bool(entry_override)
if minimal_mode:
    # Подмена точки входа — только для проверок CH-01; предупреждение, чтобы
    # сборка «не того» ядра не осталась незамеченной в журнале CI.
    print(
        "WARNING: SBX_FREEZE_ENTRY is set, freezing the check entry point "
        f"instead of the real core: {entry_override}"
    )
    entry_script = str(Path(entry_override).resolve())
else:
    entry_script = str(repo_root / "core" / "sbx_studio" / "cli.py")

datas = []
# pywinpty в режиме WinPTY (10.5.5) запускает winpty-agent.exe из каталога
# пакета, в режиме ConPTY — OpenConsole.exe. Это отдельные exe, не Python-модули
# и не DLL-зависимости, поэтому PyInstaller их сам не собирает; без агента
# каждая PtySession в замороженном ядре падает WinptyError (pty.start_failed).
datas.extend(collect_data_files("winpty", includes=["*.exe"]))
web_dist = repo_root / "web" / "dist"
if not minimal_mode:
    # Без интерфейса ядро в заморозке не сможет открыть окно: падаем сразу
    # с внятной ошибкой, а не молча собираем неполное ядро.
    if not web_dist.exists():
        raise SystemExit(
            f"web interface build not found: {web_dist} — run 'pnpm build' in web/ first "
            "(or set SBX_FREEZE_ENTRY for the CH-01 check core)"
        )
    datas.append((str(web_dist), "sbx_studio/webui"))

# Встроенные каталоги агентов и инструментов (catalogs/loader.py читает их через
# importlib.resources): PyInstaller данные пакетов сам не собирает, а без них
# рендер в заморозке не стартует. Найдено проверкой CH-01 на настоящем ядре.
catalogs_data = repo_root / "core" / "sbx_studio" / "catalogs" / "data"
if catalogs_data.is_dir():
    datas.append((str(catalogs_data), "sbx_studio/catalogs/data"))

# Демо-данные (10.12): библиотека и записи CLI для FakeSbx. app/demo.py читает
# их через importlib.resources; без них демо-режим в заморозке остаётся без
# библиотеки и статуса sbx.
demo_library_data = repo_root / "fixtures" / "demo-library"
if demo_library_data.is_dir():
    datas.append((str(demo_library_data), "sbx_studio/demo_library"))
demo_records_data = repo_root / "fixtures" / "sbx"
if demo_records_data.is_dir():
    datas.append((str(demo_records_data), "sbx_studio/demo_records"))

# Скрытые импорты, найденные проверкой CH-01
# (tools/checks/ch01_freeze/RESULTS.md): uvicorn выбирает реализацию цикла,
# HTTP и веб-сокетов условным импортом на запуске; бэкенд keyring для
# Windows, pywinpty, модули asyncio с подпроцессами на Proactor. Остальной
# стек зависимостей ядра (ruamel.yaml, httpx, jsonschema, cryptography,
# pywin32) — условные и ленивые импорты в модулях ядра, перечисляем явно.
hiddenimports = [
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    "websockets.asyncio.server",
    "websockets.asyncio.client",
    "websockets.sync.server",
    "keyring.backends.Windows",
    "winpty",
    "truststore",
    "psutil",
    "ruamel.yaml",
    "httpx",
    "jsonschema",
    "cryptography",
    "pywintypes",
    "win32api",
    "win32process",
    "win32job",
    "asyncio.windows_events",
    "asyncio.subprocess",
]

a = Analysis(
    [entry_script],
    pathex=[str(repo_root / "core")],
    hiddenimports=hiddenimports,
    datas=datas,
    excludes=["tkinter"],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="sbx-studio-core",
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
    name="sbx-studio-core",
)
