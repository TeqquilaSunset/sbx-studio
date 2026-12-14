# Ядро sbx-studio

Пакет `sbx-studio-core`: FastAPI-сервер, библиотека образов, операции, рендер
китов и адаптер `sbx` CLI. Python 3.12+, окружение — `uv`.

## Поставить и проверить

```console
uv sync --frozen
```

Проверки: `uv run pytest` — тесты, `uv run ruff check .` — линтер,
`uv run ruff format --check .` — формат, `uv run mypy` — типы,
`uv run lint-imports` — контракты зависимостей модулей.
