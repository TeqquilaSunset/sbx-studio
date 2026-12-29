"""Записи о реестровых выпусках, запущенных без импорта (T-3.1.9, FR-REG-08).

Файл данных приложения ``<data_dir>/registry/launches.json``: по записи на
хранилище, образ и версию — ``library``, ``store``, ``image``, ``version``,
``reference`` и ``digest``. Это не публикация (публикации ведёт
``PublicationStore``): запись появляется, когда выпуск найден в каталоге
подключённого OCI-хранилища без локальной публикации (например, опубликован с
другой машины), и нужна для повторного запуска без сети: приложение помнит
ссылку и digest и при недоступном реестре пробует создать песочницу из кеша
``sbx``. Записи ограничены библиотекой (``library``) и хранилищем
(``store``): при смене библиотеки чужие записи не видны, при удалении
подключения записи хранилища удаляются (``remove_store``).

Файл — JSON ``{"schema": 1, "launches": [...]}`` с плоскими camelCase-полями
(``CamelModel``). Запись атомарная (``store/atomic.py``), чтение и изменение
под ``RLock``, как у ``PublicationStore``. Отсутствующий файл читается как
пустой список; битый JSON или неверная структура сохраняются копией рядом как
``launches.json.corrupt-<hex>``, а чтение отвечает кодированной ошибкой
``store.storage_corrupt`` (``file``, ``kind``).
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import uuid4

from pydantic import Field

from sbx_studio.registry.publications import REGISTRY_DIRNAME
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.store.atomic import atomic_write_bytes, to_json_bytes

_logger = logging.getLogger(__name__)

LAUNCHES_FILE_NAME = "launches.json"
LAUNCHES_SCHEMA: Literal[1] = 1


class LaunchRecord(CamelModel):
    """Запись о реестровом выпуске для повторного запуска (без секретов)."""

    library: str
    store: str
    image: str
    version: str
    reference: str
    digest: str | None = None


class _LaunchesFile(CamelModel):
    """Файл `launches.json` схемы 1: версия схемы и список записей."""

    schema_version: Annotated[Literal[1], Field(alias="schema", serialization_alias="schema")] = 1
    launches: list[LaunchRecord] = Field(default_factory=list)


class LaunchRecordStore:
    """Читает и пишет записи о реестровых запусках; запись атомарная, под замком."""

    def __init__(self, data_dir: Path, library_id: str | None = None) -> None:
        self._dir = data_dir / REGISTRY_DIRNAME
        self._file = self._dir / LAUNCHES_FILE_NAME
        self._lock = threading.RLock()
        self._library_id = library_id

    @property
    def directory(self) -> Path:
        return self._dir

    @property
    def path(self) -> Path:
        return self._file

    def list_records(
        self,
        image: str | None = None,
        version: str | None = None,
        store: str | None = None,
        library_id: str | None = None,
    ) -> list[LaunchRecord]:
        """Записи по фильтрам образа, версии, хранилища и библиотеки."""
        scope = self._scope(library_id)
        with self._lock:
            records = self._read_locked()
        result = [
            item
            for item in records
            if (scope is None or item.library == scope)
            and (image is None or item.image == image)
            and (version is None or item.version == version)
            and (store is None or item.store == store)
        ]
        result.sort(key=_sort_key)
        return result

    def record(self, launch: LaunchRecord) -> None:
        """Добавляет запись или заменяет прежнюю по ключу `(library, store, image, version)`."""
        key = _record_key(launch)
        with self._lock:
            records = self._read_locked()
            for index, item in enumerate(records):
                if _record_key(item) == key:
                    records[index] = launch
                    break
            else:
                records.append(launch)
            self._write_locked(records)

    def remove_store(self, store_id: str, library_id: str | None = None) -> int:
        """Удаляет записи хранилища (при удалении подключения); число удалённых."""
        return self._remove(lambda item: item.store == store_id, library_id=library_id)

    def remove(
        self,
        image: str,
        version: str | None = None,
        store: str | None = None,
        library_id: str | None = None,
    ) -> int:
        """Удаляет записи образа (при необходимости — версии и хранилища)."""
        return self._remove(
            lambda item: (
                item.image == image
                and (version is None or item.version == version)
                and (store is None or item.store == store)
            ),
            library_id=library_id,
        )

    # --- внутреннее -----------------------------------------------------------

    def _scope(self, library_id: str | None) -> str | None:
        return self._library_id if library_id is None else library_id

    def _remove(self, predicate: Callable[[LaunchRecord], bool], *, library_id: str | None) -> int:
        scope = self._scope(library_id)
        with self._lock:
            records = self._read_locked()
            kept = [
                item
                for item in records
                if not ((scope is None or item.library == scope) and predicate(item))
            ]
            removed = len(records) - len(kept)
            if removed:
                self._write_locked(kept)
            return removed

    def _read_locked(self) -> list[LaunchRecord]:
        if not self._file.is_file():
            return []
        raw: bytes | None = None
        try:
            raw = self._file.read_bytes()
            document = json.loads(raw)
            return _parse_document(document)
        except (OSError, ValueError) as error:
            self._set_aside_corrupt(error, raw)
            raise CodeError(
                ErrorBody(
                    code="store.storage_corrupt",
                    params={"file": self._file.name, "kind": "launches"},
                    technical=f"launches store is corrupt: {type(error).__name__}: {error}",
                    hints=["store.hint.storage_corrupt"],
                )
            ) from error

    def _write_locked(self, records: list[LaunchRecord]) -> None:
        document = _LaunchesFile(schema_version=LAUNCHES_SCHEMA, launches=records)
        atomic_write_bytes(self._file, to_json_bytes(document))

    def _set_aside_corrupt(self, error: BaseException, raw: bytes | None) -> None:
        suffix = hashlib.sha256(raw).hexdigest()[:8] if raw is not None else uuid4().hex[:8]
        broken = self._file.with_name(f"{self._file.name}.corrupt-{suffix}")
        if raw is not None and not broken.exists():
            with contextlib.suppress(OSError):
                broken.write_bytes(raw)
        _logger.warning(
            "launch records unreadable (corrupt copy %s kept): %s: %s",
            broken.name,
            type(error).__name__,
            error,
        )


def _parse_document(document: Any) -> list[LaunchRecord]:
    """Разбирает файл схемы 1; список без обёртки тоже принимается (чтение терпимое)."""
    if isinstance(document, list):
        return [LaunchRecord.model_validate(item) for item in document]
    if not isinstance(document, dict):
        raise ValueError("launches: expected a JSON object or a list")
    parsed = _LaunchesFile.model_validate(document)
    return list(parsed.launches)


def _record_key(launch: LaunchRecord) -> tuple[str, str, str, str]:
    return (launch.library, launch.store, launch.image, launch.version)


def _sort_key(launch: LaunchRecord) -> tuple[str, str, str, str]:
    return (launch.image, launch.version, launch.store, launch.library)


__all__ = [
    "LAUNCHES_FILE_NAME",
    "LAUNCHES_SCHEMA",
    "LaunchRecord",
    "LaunchRecordStore",
]
