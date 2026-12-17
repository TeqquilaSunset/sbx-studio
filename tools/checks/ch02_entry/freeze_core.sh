#!/usr/bin/env bash
# CH-02 (часть 4): заморозка ядра для проверки Electron — как m4_frozen.py:
# web/dist из главной выкладки (только читается), PyInstaller с
# --distpath/--workpath во временном каталоге.
#
# Запуск из корня РАБОЧЕГО ДЕРЕВА checks-entry:
#   bash tools/checks/ch02_entry/freeze_core.sh <временный каталог> <главная выкладка>
# Путь главной выкладки передаётся аргументом: в репозитории личных путей нет.
set -euo pipefail

WORK="${1:?usage: freeze_core.sh <временный каталог> <главная выкладка>}"
MAIN_REPO="${2:?usage: freeze_core.sh <временный каталог> <главная выкладка>}"

# 1. web/dist из главной выкладки (источник только читается)
rm -rf "$WORK/web-dist"
mkdir -p "$WORK/web-dist"
cp -r "$MAIN_REPO/web/dist/." "$WORK/web-dist/"
rm -rf web/dist
mkdir -p web/dist
cp -r "$WORK/web-dist/." web/dist/

# 2. Зеркало в пакет ядра
uv run --no-project --python 3.12 python tools/sync_webui.py

# 3. PyInstaller: артефакты во временном каталоге
cd core
uv run python -m PyInstaller ../packaging/sbx-studio-core.spec \
  --noconfirm \
  --distpath "$WORK/dist" \
  --workpath "$WORK/build"

ls "$WORK/dist/sbx-studio-core/sbx-studio-core.exe"
echo "freeze done: $WORK/dist/sbx-studio-core"
