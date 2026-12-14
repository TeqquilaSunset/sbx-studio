# JSON-схемы файлов библиотеки

Схемы сгенерированы из Pydantic-моделей ядра (`core/sbx_studio/library/models.py`)
и зафиксированы в репозитории (раздел 10.7.1 технического дизайна, T-1.5.1).
Везде `additionalProperties: false`; имена полей — camelCase, как в файлах YAML.

| Файл | Модель | Файл библиотеки |
|---|---|---|
| `manifest.json` | `LibraryManifest` | `library.yaml` |
| `group.json` | `NetworkGroup` | `groups/<имя>.yaml` |
| `provider.json` | `Provider` | `providers/<имя>.yaml` |
| `image.json` | `Image` | `images/<имя>.yaml` |
| `store.json` | `Store` | `stores/<id>.yaml` (версия 0.2, раздел 5.9) |

Перегенерация после изменения моделей — из корня репозитория:

```bash
uv run --project core python tools/gen_schemas.py
```

Тест `core/tests/unit/library/test_library_schemas.py` сверяет зафиксированные
файлы с генерируемыми побайтово: расхождение падает, пока схемы не перегенерированы.

Схемы публикуются для интерфейса и внешних инструментов; источник истины — модели ядра.
