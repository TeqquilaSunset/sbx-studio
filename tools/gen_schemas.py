"""Генерация JSON-схем файлов библиотеки из моделей ядра (раздел 10.7.1).

Запуск из корня репозитория: `uv run --project core python tools/gen_schemas.py`.
Зафиксированные файлы `schemas/*.json` сверяются тестом побайтово, поэтому после
изменения моделей запусти утилиту и закоммить обновлённые схемы.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from sbx_studio.library.models import Image, LibraryManifest, NetworkGroup, Provider, Store

REPO_ROOT = Path(__file__).resolve().parents[1]
SCHEMA_DIR = REPO_ROOT / "schemas"

SCHEMAS: dict[str, type[Any]] = {
    "manifest": LibraryManifest,
    "group": NetworkGroup,
    "provider": Provider,
    "image": Image,
    "store": Store,
}


def schema_bytes(model: type[Any]) -> bytes:
    """Схема в читаемом UTF-8 JSON с завершающим переводом строки — байты стабильны."""
    schema = model.model_json_schema(by_alias=True)
    text = json.dumps(schema, ensure_ascii=False, indent=2) + "\n"
    return text.encode("utf-8")


def main() -> None:
    SCHEMA_DIR.mkdir(exist_ok=True)
    for name, model in SCHEMAS.items():
        path = SCHEMA_DIR / f"{name}.json"
        path.write_bytes(schema_bytes(model))
        print(f"wrote {path.relative_to(REPO_ROOT)}")


if __name__ == "__main__":
    main()
