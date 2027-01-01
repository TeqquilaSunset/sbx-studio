"""Генерация JSON-схем из ядра: файлы библиотеки (раздел 10.7.1) и схема API (10.9).

Запуск из корня репозитория: `uv run --project core python tools/gen_schemas.py`.
Зафиксированные файлы `schemas/*.json` сверяются тестами побайтово, поэтому
после изменения моделей или маршрутов запусти утилиту и закоммить обновлённые
схемы. Схему API интерфейс превращает в типы клиента: `pnpm --dir web gen:api`.
"""

from __future__ import annotations

import json
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

from sbx_studio.company.models import CompanyProfile
from sbx_studio.library.models import Image, LibraryManifest, NetworkGroup, Provider, Store

REPO_ROOT = Path(__file__).resolve().parents[1]
SCHEMA_DIR = REPO_ROOT / "schemas"
OPENAPI_NAME = "openapi.json"

SCHEMAS: dict[str, type[Any]] = {
    "manifest": LibraryManifest,
    "group": NetworkGroup,
    "provider": Provider,
    "image": Image,
    "store": Store,
    "company-profile": CompanyProfile,
}


def schema_bytes(model: type[Any]) -> bytes:
    """Схема в читаемом UTF-8 JSON с завершающим переводом строки — байты стабильны."""
    schema = model.model_json_schema(by_alias=True)
    return _json_bytes(schema)


def _json_bytes(document: dict[str, Any]) -> bytes:
    text = json.dumps(document, ensure_ascii=False, indent=2) + "\n"
    return text.encode("utf-8")


def openapi_bytes() -> bytes:
    """Схема API `/api/v1` так, как её собирает корень композиции настоящего ядра.

    Приложение собирается на временном каталоге данных в демо-режиме, с
    поддельным `sbx` и без сетевых портов: ничего не запускается и не пишется
    за пределами временного каталога. Порядок маршрутов и имена операций
    детерминированы, поэтому файл сверяется побайтово.
    """
    from sbx_studio import __version__
    from sbx_studio.api.app import create_app
    from sbx_studio.api.security import SecurityPolicy
    from sbx_studio.app.auth import AuthService
    from sbx_studio.app.composition import compose
    from sbx_studio.app.config import AppConfig
    from sbx_studio.app.state import AppState
    from sbx_studio.shared.models import utcnow
    from sbx_studio.shared.scrubber import SecretScrubber
    from sbx_studio.sbx.fake import FakeSbx
    from sbx_studio.sbx.fixtures import RecordStore
    from sbx_studio.store.settings import SettingsStore

    with tempfile.TemporaryDirectory(prefix="sbx-studio-openapi-") as tmp:
        data_dir = Path(tmp)
        scrubber = SecretScrubber()
        state = AppState(
            version=__version__,
            config=AppConfig.create(data_dir=data_dir, demo=True),
            settings=SettingsStore(data_dir / "settings.json"),
            auth=AuthService("schema-bootstrap-" + "0" * 27, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=0),
            port=0,
            started_at=utcnow(),
            webui_dir=data_dir / "webui",
        )
        composition = compose(
            state,
            sbx_api=FakeSbx(RecordStore(REPO_ROOT / "fixtures" / "sbx")),
            network_ports=False,
        )
        app = create_app(state, extra_routers=composition.routers)
        return _json_bytes(app.openapi())


def main() -> None:
    SCHEMA_DIR.mkdir(exist_ok=True)
    writers: dict[str, Callable[[], bytes]] = {
        name: (lambda model=model: schema_bytes(model)) for name, model in SCHEMAS.items()
    }
    writers[OPENAPI_NAME.removesuffix(".json")] = openapi_bytes
    for name, write in writers.items():
        path = SCHEMA_DIR / f"{name}.json"
        path.write_bytes(write())
        print(f"wrote {path.relative_to(REPO_ROOT)}")


if __name__ == "__main__":
    main()
