"""Состояние публикаций выпусков: `<data_dir>/registry/publications.json` (T-3.1.8).

Файл данных приложения (5.9.2): по записи на публикацию — идентификатор
библиотеки, образ, версия, название, хранилище, ссылка, digest, размер, дата
и хеш описания образа на момент публикации. Хеш считается `hash_model` из
`render/sources.py` (как `sourceInputs.image` у отчёта сборки), поэтому
`publication_is_stale` отвечает на вопрос «образ изменён после публикации»
по той же формуле, что и проверка расхождения сборки (FR-REG-09).

Файл — JSON `{"schema": 1, "publications": [...]}` с плоскими camelCase-полями
(`CamelModel`), время — UTC ISO 8601. Запись атомарная (`store/atomic.py`),
чтение-изменение-запись под `RLock` (как у `ProfileStore`). Отсутствующий файл
читается как пустой список; битый JSON или неверная структура сохраняются
копией рядом как `publications.json.corrupt-<hex>`, а чтение отвечает
кодированной ошибкой `store.storage_corrupt` (`file`, `kind`), а не пустым
списком.

Ключ записи (замена в `record`) — `(library, store, image, version)`.
`PublicationStore` может быть создан с `library_id`: тогда фильтрация,
счётчики и удаление по умолчанию ограничены этой библиотекой; явный
`library_id` в методе переопределяет значение по умолчанию, а `None` при
незаданном по умолчанию означает «все библиотеки». Сценарий удаления
подключения хранилища закрывает `remove_store(store_id, library_id)`.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import logging
import threading
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import uuid4

from pydantic import Field

from sbx_studio.library.models import Image
from sbx_studio.render.sources import hash_model
from sbx_studio.shared.models import CamelModel, UtcDateTime
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.store.atomic import atomic_write_bytes, to_json_bytes

_logger = logging.getLogger(__name__)

REGISTRY_DIRNAME = "registry"
PUBLICATIONS_FILE_NAME = "publications.json"
PUBLICATIONS_SCHEMA: Literal[1] = 1


def source_hash_for_image(image: Image) -> str:
    """Хеш описания образа на момент публикации (как `sourceInputs.image` рендера)."""
    return hash_model(image)


class Publication(CamelModel):
    """Запись о публикации выпуска (5.9.2); значений ключей в ней нет."""

    library: str
    store: str
    image: str
    version: str
    title: str | None = None
    reference: str
    digest: str | None = None
    size: int | None = None
    published_at: UtcDateTime
    source_hash: str

    def is_stale(self, current_hash: str) -> bool:
        """Изменился ли образ после публикации: хеш описания не совпал с текущим."""
        return publication_is_stale(self, current_hash)


class _PublicationsFile(CamelModel):
    """Файл `publications.json` схемы 1: версия схемы и список записей."""

    schema_version: Annotated[Literal[1], Field(alias="schema", serialization_alias="schema")] = 1
    publications: list[Publication] = Field(default_factory=list)


class PublicationStore:
    """Читает и пишет записи о публикациях; запись атомарная, доступ под замком."""

    def __init__(self, data_dir: Path, library_id: str | None = None) -> None:
        self._dir = data_dir / REGISTRY_DIRNAME
        self._file = self._dir / PUBLICATIONS_FILE_NAME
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
        store: str | None = None,
        library_id: str | None = None,
    ) -> list[Publication]:
        """Записи по дате, затем имени; фильтры — образ, хранилище, библиотека."""
        scope = self._scope(library_id)
        with self._lock:
            records = self._read_locked()
        result = [
            item
            for item in records
            if (scope is None or item.library == scope)
            and (image is None or item.image == image)
            and (store is None or item.store == store)
        ]
        result.sort(key=_sort_key)
        return result

    def record(self, publication: Publication) -> None:
        """Добавляет запись или заменяет прежнюю по ключу `(library, store, image, version)`."""
        key = _record_key(publication)
        with self._lock:
            records = self._read_locked()
            for index, item in enumerate(records):
                if _record_key(item) == key:
                    records[index] = publication
                    break
            else:
                records.append(publication)
            self._write_locked(records)

    def count_by_store(self, library_id: str | None = None) -> dict[str, int]:
        """Число записей по идентификаторам хранилищ (для сводки списка хранилищ)."""
        counts: dict[str, int] = {}
        for item in self.list_records(library_id=library_id):
            counts[item.store] = counts.get(item.store, 0) + 1
        return dict(sorted(counts.items()))

    def remove_store(self, store_id: str, library_id: str | None = None) -> int:
        """Удаляет все записи хранилища (при удалении подключения); число удалённых."""
        return self._remove(
            lambda item: item.store == store_id,
            library_id=library_id,
        )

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

    def is_stale(self, publication: Publication, current_hash: str) -> bool:
        """Устарела ли публикация относительно текущего хеша описания образа."""
        return publication_is_stale(publication, current_hash)

    # --- внутреннее -----------------------------------------------------------

    def _scope(self, library_id: str | None) -> str | None:
        return self._library_id if library_id is None else library_id

    def _remove(self, predicate: Callable[[Publication], bool], *, library_id: str | None) -> int:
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

    def _read_locked(self) -> list[Publication]:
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
                    params={"file": self._file.name, "kind": "publications"},
                    technical=(f"publications store is corrupt: {type(error).__name__}: {error}"),
                    hints=["store.hint.storage_corrupt"],
                )
            ) from error

    def _write_locked(self, records: list[Publication]) -> None:
        document = _PublicationsFile(schema_version=PUBLICATIONS_SCHEMA, publications=records)
        atomic_write_bytes(self._file, to_json_bytes(document))

    def _set_aside_corrupt(self, error: BaseException, raw: bytes | None) -> None:
        suffix = hashlib.sha256(raw).hexdigest()[:8] if raw is not None else uuid4().hex[:8]
        broken = self._file.with_name(f"{self._file.name}.corrupt-{suffix}")
        if raw is not None and not broken.exists():
            with contextlib.suppress(OSError):
                broken.write_bytes(raw)
        _logger.warning(
            "publications unreadable (corrupt copy %s kept): %s: %s",
            broken.name,
            type(error).__name__,
            error,
        )


def _parse_document(document: Any) -> list[Publication]:
    """Разбирает файл схемы 1; список без обёртки тоже принимается (чтение терпимое)."""
    if isinstance(document, list):
        return [Publication.model_validate(item) for item in document]
    if not isinstance(document, dict):
        raise ValueError("publications: expected a JSON object or a list")
    parsed = _PublicationsFile.model_validate(document)
    return list(parsed.publications)


def _record_key(publication: Publication) -> tuple[str, str, str, str]:
    return (publication.library, publication.store, publication.image, publication.version)


def _sort_key(publication: Publication) -> tuple[datetime, str, str, str, str]:
    return (
        publication.published_at,
        publication.image,
        publication.version,
        publication.store,
        publication.library,
    )


def publication_is_stale(publication: Publication, current_hash: str) -> bool:
    """Устарела ли публикация: хеш описания образа на момент публикации не совпал."""
    return publication.source_hash != current_hash


__all__ = [
    "PUBLICATIONS_FILE_NAME",
    "PUBLICATIONS_SCHEMA",
    "REGISTRY_DIRNAME",
    "Publication",
    "PublicationStore",
    "publication_is_stale",
    "source_hash_for_image",
]
