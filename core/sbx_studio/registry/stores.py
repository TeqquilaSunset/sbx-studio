"""Хранилища образов библиотеки: список, чтение, запись и удаление (T-3.1.1, FR-REG-01).

Хранилище описано файлом ``stores/<id>.yaml`` (5.9): служба работает поверх
``Library``, поэтому запись идёт с проверкой документа, сохранением истории и
блокировкой библиотеки. Сетевых клиентов и учётных данных здесь нет: удаление
подключения убирает только описание из библиотеки и не трогает файлы в
удалённом хранилище. Признак наличия учётных данных приходит необязательным
портом ``credential_present``; без порта для входа по учётным данным он
неизвестен (``None``), для анонимного входа ключ не нужен (``False``).
Число публикаций пока 0 — состояние публикаций появляется в T-3.1.8.

Коды ошибок: ``store.not_found``, ``store.name_invalid`` (из библиотеки),
``library.file_changed``, ``library.validation_failed``, ``yaml.unsupported``.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any, Literal, cast

from sbx_studio.library.models import Store, StoreAuth, StoreFile
from sbx_studio.library.service import Library, LibraryDocument, LibraryService
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody


class StoreSummary(CamelModel):
    """Хранилище в списке: поля документа, хеш основы и состояние подключения."""

    id: str
    title: str
    kind: Literal["oci", "file"]
    endpoint: str
    namespace: str
    auth: StoreAuth
    base_hash: str
    path_prefix: str | None = None
    ca: str | None = None
    file: StoreFile | None = None
    publication_count: int = 0
    credential_present: bool | None = None


class StoreService:
    """Хранилища текущей библиотеки: сводки, документ и удаление подключения."""

    def __init__(
        self,
        library: LibraryService,
        *,
        credential_present: Callable[[Store], bool] | None = None,
    ) -> None:
        self._library = library
        self._credential_present = credential_present

    @property
    def library(self) -> LibraryService:
        return self._library

    def current_library(self) -> Library:
        return self._library.current()

    def list_stores(self) -> list[StoreSummary]:
        """Сводки хранилищ текущей библиотеки в порядке имён файлов."""
        bound = self.current_library()
        result: list[StoreSummary] = []
        for summary in bound.list_documents("store"):
            try:
                document = bound.read_document("store", summary.id, check_changes=False)
            except CodeError:
                continue  # битые файлы перечисляет проверка библиотеки, а не список
            model = cast(Store, document.model)
            result.append(
                StoreSummary(
                    id=summary.id,
                    title=model.title,
                    kind=model.kind,
                    endpoint=model.endpoint,
                    namespace=model.namespace,
                    path_prefix=model.path_prefix,
                    auth=model.auth,
                    ca=model.ca,
                    file=model.file,
                    base_hash=document.hash,
                    publication_count=0,
                    credential_present=self._credential_state(model),
                )
            )
        return result

    def read_store(self, name: str) -> LibraryDocument:
        """Документ хранилища; отсутствующее — ``store.not_found``."""
        bound = self.current_library()
        try:
            return bound.read_document("store", name)
        except CodeError as error:
            if error.body.code == "file.not_found":
                raise _store_not_found(name) from error
            raise

    def write_store(
        self, name: str, document: dict[str, Any], base_hash: str | None
    ) -> LibraryDocument:
        """Создаёт или обновляет ``stores/<id>.yaml`` с проверкой и ``baseHash``."""
        return self.current_library().write_document("store", name, document, base_hash)

    def delete_store(self, name: str) -> None:
        """Удаляет подключение из библиотеки; файлы в удалённом хранилище не трогаются."""
        bound = self.current_library()
        try:
            bound.delete_document("store", name)
        except CodeError as error:
            if error.body.code == "file.not_found":
                raise _store_not_found(name) from error
            raise

    def _credential_state(self, model: Store) -> bool | None:
        if model.auth.method == "anonymous":
            return False
        if self._credential_present is None:
            return None
        return self._credential_present(model)


def _store_not_found(name: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.not_found",
            params={"value": name},
            technical=f"store {name} not found in library",
        )
    )


__all__ = ["StoreService", "StoreSummary"]
