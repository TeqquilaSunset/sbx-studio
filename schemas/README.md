# JSON-схемы ядра

Схемы файлов библиотеки сгенерированы из Pydantic-моделей ядра
(`core/sbx_studio/library/models.py`) и зафиксированы в репозитории (раздел 10.7.1
технического дизайна, T-1.5.1).
Везде `additionalProperties: false`; имена полей — camelCase, как в файлах YAML.

| Файл | Модель | Файл библиотеки |
|---|---|---|
| `manifest.json` | `LibraryManifest` | `library.yaml` |
| `group.json` | `NetworkGroup` | `groups/<имя>.yaml` |
| `provider.json` | `Provider` | `providers/<имя>.yaml` |
| `image.json` | `Image` | `images/<имя>.yaml` |
| `store.json` | `Store` | `stores/<id>.yaml` (версия 0.2, раздел 5.9) |

Перегенерация после изменения моделей или маршрутов API — из корня репозитория:

```bash
uv run --project core python tools/gen_schemas.py
```

Тесты `core/tests/unit/library/test_library_schemas.py` и
`core/tests/unit/app/test_openapi_schema.py` сверяют зафиксированные файлы с
генерируемыми побайтово: расхождение падает, пока схемы не перегенерированы.

## Схема API

`openapi.json` — схема OpenAPI всех маршрутов `/api/v1` так, как их собирает
корень композиции (`core/sbx_studio/app/composition.py`): приложение собирается
на временном каталоге данных в демо-режиме, ничего не запускается. Интерфейс
превращает её в типы клиента: `pnpm --dir web gen:api` →
`web/src/shared/api/schema.d.ts`; шаг конвейера `pnpm gen:api:check` падает,
если типы в репозитории старее схемы.

Схемы публикуются для интерфейса и внешних инструментов; источник истины — модели и маршруты ядра.
