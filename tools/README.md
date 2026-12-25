# Утилиты разработки

| Утилита | Назначение и запуск (из корня репозитория) |
|---|---|
| `record_sbx.py` | запись очищенных ответов `sbx` CLI в `fixtures/sbx/`; запуск: `uv run --no-project --python 3.12 python tools/record_sbx.py --help` |
| `gen_schemas.py` | генерация JSON-схем в `schemas/` из моделей ядра и схемы API (`openapi.json`) из корня композиции; запуск: `uv run --project core python tools/gen_schemas.py`; после неё в интерфейсе — `pnpm --dir web gen:api` |
| `check-doc-links.mjs` | проверка относительных ссылок в документах; запуск: `node tools/check-doc-links.mjs` |
| `ci_local.py` | локальный прогон заданий `.github/workflows/ci.yml`; запуск: `uv run --no-project --python 3.12 python tools/ci_local.py [--list] [core,web]` |
| `sync_webui.py` | зеркалирует собранный интерфейс `web/dist` в `core/sbx_studio/webui` (копия и удаление устаревшего; `__init__.py` пакета и `__pycache__` не трогает). Запуск из корня: `uv run --no-project --python 3.12 python tools/sync_webui.py`, сверка без записи — `--check` (код 1 — расходится). Перед сборкой ядра нужен `pnpm --dir web install --frozen-lockfile && pnpm --dir web build` |
| `checks/` | разовые проверки этапа (CH-01, 03, 04, 05, 11, 12, 17, 18, 19, 26 и `builder_driver` — выбор сборщика buildx), у каждой свой `RESULTS.md`; `fake_core.py` — подделка ядра для тестов пусковых команд |
| `lab/nexus/` | стенд Nexus Repository 3 для проверок CH-20…CH-25, см. `tools/lab/nexus/README.md` |
| `ux-audit/` | снимки экранов и числовые замеры интерфейса в браузере (демо-режим и режим-заглушка): таблицы за краем, меню, доля мелкого серого текста; запуск из корня: `bash tools/ux-audit/run.sh` (ключи `--skip-demo`, `--measure-only`), см. `tools/ux-audit/README.md` |

`ci_local.py` без аргументов запускает все задания, `--list` печатает шаги без выполнения,
аргументы `core,web` выбирают задания; сверка множества заданий с `ci.yml` идёт при каждом запуске.
