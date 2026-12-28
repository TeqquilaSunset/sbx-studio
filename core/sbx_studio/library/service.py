"""Библиотеки: создание со стартовым набором, подключение, список, текущая (T-1.5.4).

`LibraryService` — корневой объект пакета; несколько библиотек живут в
`SettingsStore`, текущая — `current_library` (FR-LIB-01, FR-LIB-02, FR-APP-02).
Операции с файлами — синхронные функции; API вызывает их через `asyncio.to_thread`.
Ошибки — `CodeError` с кодами: текст для пользователя собирает интерфейс.

Коды ошибок: `library.no_current`, `library.not_found`, `library.manifest_missing`,
`library.manifest_invalid`, `library.already_exists`, `library.already_attached`,
`library.last_one`, `library.path_invalid`, `library.path_escape`,
`library.name_invalid`, `library.file_changed`, `library.validation_failed`,
`network.group_in_use`, `file.not_found`, `file.unreadable`, `file.invalid`,
`file.not_text`, `file.kind_invalid`, `image.name_invalid`, `group.name_invalid`,
`provider.name_invalid`, `store.name_invalid`, `yaml.unsupported`.
"""

from __future__ import annotations

import logging
import os
import re
import threading
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any

from pydantic import Field, ValidationError
from ruamel.yaml.comments import CommentedMap

from sbx_studio.library.models import IMAGE_NAME_PATTERN, Image, Provider, Store
from sbx_studio.library.refs import DocumentRef, ReferenceIndex, collect_references
from sbx_studio.library.starter import MANIFEST_NAME, create_starter_library
from sbx_studio.library.validate import (
    DIR_BY_KIND,
    KNOWN_TOOLS,
    MODEL_BY_KIND,
    ValidationResult,
    validate_document,
    validate_document_warnings,
    validate_library,
)
from sbx_studio.library.watcher import (
    FileChange,
    LibraryChange,
    LibraryWatcher,
    content_hash,
)
from sbx_studio.library.yaml_io import (
    NEW_FORMATTING,
    YamlDecodeError,
    YamlFormatting,
    YamlMultipleDocumentsError,
    YamlReadError,
    dump_bytes,
    load_bytes,
    load_file,
    merge_map,
    new_map,
    replace_values,
    round_trip_equal,
    save_document,
    save_history,
    to_plain,
)
from sbx_studio.shared.models import CamelModel, format_utc
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.text import Params
from sbx_studio.store.atomic import atomic_write_bytes
from sbx_studio.store.settings import (
    LIBRARY_NAME_MAX_LENGTH,
    LibraryRef,
    SettingsStore,
    new_library_id,
)

_logger = logging.getLogger(__name__)

DOCUMENT_KINDS: tuple[str, ...] = ("group", "provider", "image", "store", "certificate")

# Имя документа (имя файла без расширения) — одно строгое правило для всех видов:
# буквы, цифры, дефисы, длина 2-41 (5.2.5 для образов; остальные виды — так же).
# Слэши, точки и служебные символы запрещены: имя уходит в путь как есть.
DOCUMENT_NAME_PATTERN = IMAGE_NAME_PATTERN

# Предел глубины дерева файлов; глубже — узел без детей (NFR-перф: ответ конечен).
MAX_TREE_DEPTH = 16


class LibraryInfo(CamelModel):
    """Библиотека в списке: идентификатор, название, путь, признак текущей."""

    id: str
    name: str
    path: str
    is_current: bool = False


class DocumentSummary(CamelModel):
    """Краткое описание документа для списков."""

    id: str
    title: str
    hash: str
    modified_at: str


class FileNode(CamelModel):
    """Узел дерева файлов библиотеки."""

    name: str
    path: str
    kind: str  # "dir" | "file"
    children: list[FileNode] = Field(default_factory=list)


class SourceFile(CamelModel):
    """Исходник файла: только чтение (правка текста — FR-LIB-07, версия 0.2)."""

    path: str
    content: str
    hash: str
    modified_at: str


@dataclass
class LibraryDocument:
    """Документ библиотеки: узел ruamel, модель, хеш и время изменения файла."""

    relative: PurePosixPath
    node: CommentedMap
    formatting: YamlFormatting
    model: Any
    hash: str
    modified_at: str
    # Предупреждения проверки, полученные при сохранении (FR-ENV-02).
    warnings: list[Issue] = field(default_factory=list)

    def document_json(self) -> dict[str, Any]:
        """Документ в виде JSON (camelCase), как его отдаёт и принимает API."""
        result = self.model.model_dump(mode="json", by_alias=True)
        return dict(result) if isinstance(result, dict) else {}


class Library:
    """Одна библиотека: путь и операции чтения и записи документов (10.7)."""

    def __init__(
        self,
        library_id: str,
        name: str,
        root: Path,
        *,
        known_tools: Iterable[str] = KNOWN_TOOLS,
    ) -> None:
        self.id = library_id
        self.name = name
        self.root = root
        self.known_tools = tuple(known_tools)
        self.watcher = LibraryWatcher(root)
        self._change_handlers: list[Callable[[LibraryChange], None]] = []
        self._notifying = False
        # Последовательность «проверка → вливание → запись → история» атомарна
        # между потоками: два одновременных сохранения не теряют правку молча.
        self._lock = threading.RLock()

    # --- Внешние изменения (10.7.5) ---

    def add_change_listener(self, handler: Callable[[LibraryChange], None]) -> None:
        self._change_handlers.append(handler)

    def check_external_changes(self) -> list[FileChange]:
        """Проверка перед чтением: изменённые файлы перечитаны, слушатели уведомлены."""
        if self._notifying:
            return []
        changes = self.watcher.poll()
        if changes:
            self._notify(changes)
        return changes

    def _notify(self, changes: list[FileChange]) -> None:
        change = LibraryChange(
            library=self.id,
            files=[item.path for item in changes],
            data={"hashes": {item.path: item.hash for item in changes if item.hash is not None}},
        )
        self._notifying = True
        try:
            for handler in list(self._change_handlers):
                try:
                    handler(change)
                except Exception:  # слушатель не должен ломать чтение
                    _logger.exception("library change handler failed")
        finally:
            self._notifying = False

    # --- Чтение ---

    def manifest(self) -> LibraryDocument:
        return self.read_document("manifest", None)

    def read_document(
        self, kind: str, name: str | None, *, check_changes: bool = True
    ) -> LibraryDocument:
        """Читает документ; перед чтением проверяет внешние изменения (10.7.5).

        `check_changes=False` — для списков: опрос один на список, иначе каждая
        строка стоила бы обхода всех файлов (NFR-PERF-04).
        """
        if check_changes:
            self.check_external_changes()
        _check_model_kind(kind)
        relative, path = self._document_path(kind, name)
        if not path.is_file():
            raise CodeError(_error_body("file.not_found", {"file": str(relative)}))
        try:
            raw = path.read_bytes()
            stat = path.stat()
        except OSError as error:
            # Файл, запертый другой программой, — кодированная ошибка, не 500.
            raise CodeError(
                _error_body("file.unreadable", {"file": str(relative)}, technical=_os_error(error))
            ) from error
        node, formatting = _parse_document(raw, relative)
        model: Any
        try:
            model = MODEL_BY_KIND[kind].model_validate(to_plain(node))
        except ValidationError as error:
            raise CodeError(
                _error_body(
                    "file.invalid",
                    {"file": str(relative)},
                    details=[
                        Issue(
                            file=str(relative),
                            code="schema.invalid",
                            params={
                                "loc": ".".join(str(part) for part in item["loc"]),
                                "reason": item["type"],
                                "message": item["msg"],
                            },
                        )
                        for item in error.errors(include_url=False)
                    ],
                )
            ) from error
        return LibraryDocument(
            relative=relative,
            node=node,
            formatting=formatting,
            model=model,
            hash=content_hash(raw),
            modified_at=format_utc(datetime.fromtimestamp(stat.st_mtime, tz=UTC)),
        )

    def list_documents(self, kind: str) -> list[DocumentSummary]:
        """Список документов каталога: идентификатор, название, хеш, время.

        Внешние изменения проверяются один раз на список; дальше файлы читаются
        без опроса — иначе список был бы квадратичен по числу документов.
        """
        if kind not in DIR_BY_KIND:
            raise CodeError(_error_body("file.kind_invalid", {"kind": kind}))
        self.check_external_changes()
        summaries: list[DocumentSummary] = []
        folder = self.root / DIR_BY_KIND[kind]
        if not folder.is_dir():
            return summaries
        for path in sorted(folder.glob("*.pem" if kind == "certificate" else "*.yaml")):
            title = path.stem
            if kind == "certificate":
                try:
                    stat = path.stat()
                    hash_value = content_hash(path.read_bytes())
                except OSError:
                    continue  # недоступный сертификат перечисляет проверка
                modified = format_utc(datetime.fromtimestamp(stat.st_mtime, tz=UTC))
            else:
                try:
                    document = self.read_document(kind, path.stem, check_changes=False)
                except CodeError:
                    continue  # битые файлы перечисляет проверка, а не список
                title = str(getattr(document.model, "title", path.stem))
                hash_value = document.hash
                modified = document.modified_at
            summaries.append(
                DocumentSummary(id=path.stem, title=title, hash=hash_value, modified_at=modified)
            )
        return summaries

    def counts(self) -> dict[str, int]:
        """Число читаемых сущностей по видам — для карточки библиотеки."""
        counts, _ = self.counts_and_broken()
        return counts

    def counts_and_broken(self) -> tuple[dict[str, int], int]:
        """Счётчики по видам и число битых файлов (не прошедших чтение).

        Счётчики разделов считают только показываемые записи — как и списки;
        файлы документов, не прошедшие чтение, попадают в отдельное число (T-3.13.40).
        """
        result: dict[str, int] = {}
        broken = 0
        for kind, directory in DIR_BY_KIND.items():
            if kind == "certificate":
                folder = self.root / directory
                result[kind] = len(list(folder.glob("*.pem"))) if folder.is_dir() else 0
                continue
            if kind == "manifest":
                count = 0
                if (self.root / MANIFEST_NAME).is_file():
                    try:
                        self.read_document("manifest", None, check_changes=False)
                    except CodeError:
                        broken += 1
                    else:
                        count = 1
                result[kind] = count
                continue
            folder = self.root / directory
            count = 0
            if folder.is_dir():
                for path in sorted(folder.glob("*.yaml")):
                    try:
                        self.read_document(kind, path.stem, check_changes=False)
                    except CodeError:
                        broken += 1
                        continue
                    count += 1
            result[kind] = count
        return result, broken

    def files_tree(self) -> FileNode:
        """Дерево файлов библиотеки без генерируемого `.studio/` и скрытых каталогов.

        Глубина ограничена, в точки повторного входа (замкнутый junction,
        символическая ссылка на предка) наблюдатель не заходит: ответ конечен.
        """
        return self._tree(self.root, "", 0, {os.path.realpath(self.root)})

    def _tree(self, folder: Path, prefix: str, depth: int, visited: set[str]) -> FileNode:
        children: list[FileNode] = []
        try:
            entries = sorted(folder.iterdir(), key=lambda item: (item.is_file(), item.name.lower()))
        except OSError:
            entries = []
        for entry in entries:
            if entry.name.startswith("."):
                continue  # .studio/, .gitignore и прочее генерируемое или служебное
            relative = f"{prefix}{entry.name}"
            if entry.is_dir():
                node = FileNode(name=entry.name, path=relative, kind="dir")
                real = os.path.realpath(entry)
                if depth < MAX_TREE_DEPTH and real not in visited:
                    visited.add(real)
                    node.children = self._tree(entry, f"{relative}/", depth + 1, visited).children
                children.append(node)
            elif entry.is_file():
                children.append(FileNode(name=entry.name, path=relative, kind="file"))
        name = folder.name or self.root.name
        return FileNode(name=name, path=prefix.rstrip("/") or ".", kind="dir", children=children)

    def source(self, relative: str) -> SourceFile:
        """Исходник файла по относительному пути; путь не выходит за пределы библиотеки."""
        path = self.resolve_path(relative)
        if not path.is_file():
            raise CodeError(_error_body("file.not_found", {"file": relative}))
        try:
            raw = path.read_bytes()
            stat = path.stat()
        except OSError as error:
            # Файл, запертый другой программой, — кодированная ошибка, не 500.
            raise CodeError(
                _error_body(
                    "file.unreadable",
                    {"file": relative, "reason": type(error).__name__},
                    technical=_os_error(error),
                )
            ) from error
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError as error:
            raise CodeError(_error_body("file.not_text", {"file": relative})) from error
        return SourceFile(
            path=PurePosixPath(relative).as_posix(),
            content=text,
            hash=content_hash(raw),
            modified_at=format_utc(datetime.fromtimestamp(stat.st_mtime, tz=UTC)),
        )

    def write_source(self, relative: str, content: str, base_hash: str | None) -> SourceFile:
        """Сохраняет текст исходника документа с моделью (FR-LIB-07, FR-IMG-06).

        Текст разбирается и проверяется до записи; комментарии пользователя
        сохраняются, так как пишется разобранный узел (10.7.2). Файл вне видов
        документов с моделью (образ, группа, провайдер, хранилище) отклоняется.
        """
        normalized = PurePosixPath(relative)
        path = self.resolve_path(relative)
        relative_text = normalized.as_posix()
        with self._lock:
            if not path.is_file():
                raise CodeError(_error_body("file.not_found", {"file": relative_text}))
            kind, name = _source_document_kind(normalized, relative_text)
            try:
                raw = path.read_bytes()
            except OSError as error:
                raise CodeError(
                    _error_body(
                        "file.unreadable",
                        {"file": relative_text},
                        technical=_os_error(error),
                    )
                ) from error
            current_hash = content_hash(raw)
            if base_hash != current_hash:
                raise CodeError(
                    _error_body(
                        "library.file_changed",
                        {"file": relative_text},
                        technical=(
                            f"base hash mismatch for {relative_text}: "
                            f"client {base_hash!r}, file {current_hash!r}"
                        ),
                    )
                )
            node, formatting = _parse_source_text(content, relative_text)
            if not round_trip_equal(dump_bytes(node, formatting), content.encode("utf-8")):
                # Круг не воспроизводит текст: сохранение переписало бы файл за
                # пределами правки. Как и у правки формой — отказ до записи.
                raise CodeError(
                    _error_body(
                        "yaml.unsupported",
                        {"file": relative_text, "reason": "round_trip"},
                        technical=f"round trip of {relative_text} is not byte-identical",
                        hints=["yaml.source_roundtrip"],
                    )
                )
            issues = validate_document(kind, name, node)
            if issues:
                raise CodeError(
                    _error_body(
                        "library.validation_failed",
                        {"file": relative_text},
                        details=list(issues),
                    )
                )
            save_document(self.root, normalized, node, formatting)
            self.watcher.snapshot()
        return self.source(relative)

    def resolve_path(self, relative: str) -> Path:
        """Относительный путь внутри библиотеки; выход за корень — ошибка (400)."""
        candidate = PurePosixPath(relative)
        if candidate.is_absolute() or ".." in candidate.parts:
            raise CodeError(_error_body("library.path_escape", {"path": relative}))
        resolved = (self.root / Path(*candidate.parts)).resolve()
        try:
            resolved.relative_to(self.root.resolve())
        except ValueError as error:
            raise CodeError(_error_body("library.path_escape", {"path": relative})) from error
        return resolved

    def _document_path(self, kind: str, name: str | None) -> tuple[PurePosixPath, Path]:
        """Путь документа по виду и имени: имя по правилам, путь не выходит за корень."""
        relative = _relative_path(kind, name)
        return relative, self._contained_path(relative)

    def _contained_path(self, relative: PurePosixPath) -> Path:
        """Второй слой защиты путей: итоговый путь обязан остаться внутри корня."""
        path = self.root.joinpath(*relative.parts)
        try:
            path.resolve().relative_to(self.root.resolve())
        except ValueError as error:
            raise CodeError(_error_body("library.path_escape", {"path": str(relative)})) from error
        return path

    # --- Запись и удаление ---

    def write_document(
        self, kind: str, name: str | None, data: dict[str, Any], base_hash: str | None
    ) -> LibraryDocument:
        """Сохраняет документ формы: проверка, вливание с сохранением комментариев (10.7.4).

        Последовательность «проверка хеша → вливание → запись → история» выполняется
        под блокировкой и по одному чтению файла: два одновременных сохранения с одним
        `baseHash` дают один успех, проигравший получает `library.file_changed`.
        Файл с конструкциями вне обратного круга (10.7.2) сохранению не подлежит:
        первое же сохранение переписало бы их молча.
        """
        _check_model_kind(kind)
        relative = _relative_path(kind, name)
        with self._lock:
            path = self._contained_path(relative)
            formatting = NEW_FORMATTING
            node: CommentedMap
            if path.is_file():
                try:
                    raw = path.read_bytes()
                except OSError as error:
                    raise CodeError(
                        _error_body(
                            "file.unreadable", {"file": str(relative)}, technical=_os_error(error)
                        )
                    ) from error
                current_hash = content_hash(raw)
                if base_hash != current_hash:
                    raise CodeError(
                        _error_body(
                            "library.file_changed",
                            {"file": str(relative)},
                            technical=(
                                f"base hash mismatch for {relative}: "
                                f"client {base_hash!r}, file {current_hash!r}"
                            ),
                        )
                    )
                node, formatting = _parse_document(raw, relative)
                if not round_trip_equal(dump_bytes(node, formatting), raw):
                    # Круг не воспроизводит исходник: правка через форму переписала бы
                    # файл за пределами правки. Чтение и проверка продолжают работать.
                    raise CodeError(
                        _error_body(
                            "yaml.unsupported",
                            {"file": str(relative)},
                            technical=f"round trip of {relative} is not byte-identical",
                            hints=["yaml.edit_source"],
                        )
                    )
                merge_map(node, data)
            else:
                node = new_map(data)
            issues = validate_document(kind, name, node)
            if issues:
                raise CodeError(
                    _error_body(
                        "library.validation_failed",
                        {"file": str(relative)},
                        details=list(issues),
                    )
                )
            warnings = validate_document_warnings(kind, name, node)
            save_document(self.root, relative, node, formatting, warnings=warnings)
            document = self.read_document(kind, name)
            document.warnings = list(warnings)
            # Снимок после своего сохранения: таймер не увидит изменения повторно,
            # событие `library.changed` об изменении — одно (10.7.5).
            self.watcher.snapshot()
            return document

    def copy_document(
        self,
        kind: str,
        source: LibraryDocument,
        new_name: str,
        changes: dict[str, Any] | None = None,
    ) -> tuple[LibraryDocument, bool]:
        """Копия документа под новым именем с сохранением исходника (10.7.4).

        Если исходник проходит обратный круг, пишется его узел с заменой только
        перечисленных ключей — комментарии и форматирование сохраняются. Иначе
        документ собирается из модели прежним путём. Возвращает документ и
        признак «исходник сохранён».
        """
        _check_model_kind(kind)
        relative = _relative_path(kind, new_name)
        data = source.document_json()
        if changes:
            data.update(changes)
        with self._lock:
            source_path = self._contained_path(source.relative)
            raw: bytes | None = None
            try:
                raw = source_path.read_bytes()
            except OSError:
                raw = None
            preserved = (
                raw is not None
                and content_hash(raw) == source.hash
                and round_trip_equal(dump_bytes(source.node, source.formatting), raw)
            )
            if not preserved:
                document = self.write_document(kind, new_name, data, None)
                return document, False
            path = self._contained_path(relative)
            if path.is_file():
                raise CodeError(
                    _error_body(
                        "library.file_changed",
                        {"file": str(relative)},
                        technical=f"target document already exists: {relative}",
                    )
                )
            if changes:
                replace_values(source.node, changes)
            issues = validate_document(kind, new_name, source.node)
            if issues:
                raise CodeError(
                    _error_body(
                        "library.validation_failed",
                        {"file": str(relative)},
                        details=list(issues),
                    )
                )
            warnings = validate_document_warnings(kind, new_name, source.node)
            save_document(self.root, relative, source.node, source.formatting, warnings=warnings)
            document = self.read_document(kind, new_name)
            document.warnings = list(warnings)
            self.watcher.snapshot()
            return document, True

    def delete_document(self, kind: str, name: str) -> None:
        """Удаляет файл документа; предыдущая версия остаётся в истории (10.7.4)."""
        with self._lock:
            relative, path = self._document_path(kind, name)
            if not path.is_file():
                raise CodeError(_error_body("file.not_found", {"file": str(relative)}))
            if kind == "group":
                referencers = self.group_referencers(name)
                if referencers:
                    raise CodeError(
                        _error_body(
                            "network.group_in_use",
                            {"group": name},
                            details=[
                                Issue(
                                    file=ref.file,
                                    key=ref.key,
                                    code="network.group_in_use.reference",
                                    params={"id": name, "kind": ref.kind},
                                )
                                for ref in referencers
                            ],
                        )
                    )
            try:
                raw = path.read_bytes()
            except OSError as error:
                raise CodeError(
                    _error_body(
                        "file.unreadable", {"file": str(relative)}, technical=_os_error(error)
                    )
                ) from error
            # Прежняя версия — в историю до удаления: файл не пропадает бесследно.
            save_history(self.root, relative, raw)
            try:
                path.unlink()
            except OSError as error:
                raise CodeError(
                    _error_body(
                        "file.unreadable", {"file": str(relative)}, technical=_os_error(error)
                    )
                ) from error
            self.check_external_changes()

    # --- Сертификаты (5.2.4, T-2.7.15) ---

    def _certificate_relative(self, name: str) -> PurePosixPath:
        return PurePosixPath(DIR_BY_KIND["certificate"]) / f"{name}.pem"

    def certificate_path(self, name: str) -> Path:
        """Путь ``certs/<имя>.pem``; имя проверяет служба сертификатов."""
        return self._contained_path(self._certificate_relative(name))

    def read_certificate(self, name: str) -> bytes:
        """Байты файла сертификата; отсутствующий файл — ``file.not_found``."""
        relative = self._certificate_relative(name)
        path = self._contained_path(relative)
        if not path.is_file():
            raise CodeError(_error_body("file.not_found", {"file": str(relative)}))
        try:
            return path.read_bytes()
        except OSError as error:
            raise CodeError(
                _error_body("file.unreadable", {"file": str(relative)}, technical=_os_error(error))
            ) from error

    def write_certificate(
        self, name: str, data: bytes, *, warnings: list[Issue] | None = None
    ) -> None:
        """Атомарно пишет ``certs/<имя>.pem``; прежняя версия — в историю (10.7.4).

        Сбой истории после записанного файла не роняет импорт: журналируется и
        (если передан список предупреждений) даёт предупреждение
        `library.history_failed`, как у ``save_document``.
        """
        relative = self._certificate_relative(name)
        with self._lock:
            self.check_external_changes()
            path = self._contained_path(relative)
            previous: bytes | None = None
            if path.is_file():
                try:
                    previous = path.read_bytes()
                except OSError as error:
                    raise CodeError(
                        _error_body(
                            "file.unreadable", {"file": str(relative)}, technical=_os_error(error)
                        )
                    ) from error
            try:
                atomic_write_bytes(path, data)
            except OSError as error:
                raise CodeError(
                    _error_body(
                        "file.unreadable", {"file": str(relative)}, technical=_os_error(error)
                    )
                ) from error
            if previous is not None:
                try:
                    save_history(self.root, relative, previous)
                except Exception as error:
                    _logger.warning(
                        "history write failed for %s: %s: %s",
                        relative,
                        type(error).__name__,
                        error,
                    )
                    if warnings is not None:
                        warnings.append(
                            Issue(
                                code="library.history_failed",
                                file=str(relative),
                                params={"file": str(relative)},
                            )
                        )
            self.watcher.snapshot()

    def delete_certificate(self, name: str) -> None:
        """Удаляет ``certs/<имя>.pem``; прежняя версия — в историю (10.7.4)."""
        relative = self._certificate_relative(name)
        with self._lock:
            path = self._contained_path(relative)
            if not path.is_file():
                raise CodeError(_error_body("file.not_found", {"file": str(relative)}))
            try:
                raw = path.read_bytes()
            except OSError as error:
                raise CodeError(
                    _error_body(
                        "file.unreadable", {"file": str(relative)}, technical=_os_error(error)
                    )
                ) from error
            save_history(self.root, relative, raw)
            try:
                path.unlink()
            except OSError as error:
                raise CodeError(
                    _error_body(
                        "file.unreadable", {"file": str(relative)}, technical=_os_error(error)
                    )
                ) from error
            self.check_external_changes()

    # --- Ссылки ---

    def reference_index(self) -> ReferenceIndex:
        """Обратные ссылки между файлами (FR-LIB-03); битые файлы пропускаются."""
        images: dict[str, Image] = {}
        providers: dict[str, Provider] = {}
        stores: dict[str, Store] = {}
        folders: dict[str, Path] = {
            "image": self.root / "images",
            "provider": self.root / "providers",
            "store": self.root / "stores",
        }
        collections: dict[str, dict[str, Any]] = {
            "image": images,
            "provider": providers,
            "store": stores,
        }
        for kind, folder in folders.items():
            if not folder.is_dir():
                continue
            for path in sorted(folder.glob("*.yaml")):
                try:
                    model = MODEL_BY_KIND[kind].model_validate(to_plain(load_file(path)[0]))
                except (YamlReadError, ValidationError):
                    continue
                collections[kind][path.stem] = model
        return collect_references(images, providers, stores)

    def group_referencers(self, group_id: str) -> list[DocumentRef]:
        """Кто ссылается на группу: файлы и ключи (для защиты от удаления, FR-LIB-03)."""
        return self.reference_index().group_referencers(group_id)

    # --- Проверка ---

    def validate(self) -> ValidationResult:
        """Проверка всех файлов библиотеки (FR-LIB-05)."""
        return validate_library(self.root, known_tools=self.known_tools)


class LibraryService:
    """Список библиотек в настройках, создание, подключение, текущая (FR-LIB-01)."""

    def __init__(
        self,
        settings: SettingsStore,
        *,
        known_tools: Iterable[str] = KNOWN_TOOLS,
    ) -> None:
        self._settings = settings
        self._known_tools = tuple(known_tools)
        self._libraries: dict[str, Library] = {}
        self._change_handlers: list[Callable[[LibraryChange], None]] = []
        self._watching = False  # таймеры запущены (start_watching) — см. _attach

    # --- Список и текущая ---

    def list_libraries(self) -> list[LibraryInfo]:
        data = self._settings.data
        return [
            LibraryInfo(
                id=item.id,
                name=item.name,
                path=item.path,
                is_current=item.id == data.current_library,
            )
            for item in data.libraries
        ]

    def current(self) -> Library:
        """Текущая библиотека; если её нет — состояние «нужен онбординг»."""
        data = self._settings.data
        if data.current_library is None:
            raise CodeError(_error_body("library.no_current", {}))
        return self.get(data.current_library)

    def get(self, library_id: str) -> Library:
        for item in self._settings.data.libraries:
            if item.id == library_id:
                return self._library_object(item.id, item.name, Path(item.path))
        raise CodeError(_error_body("library.not_found", {"id": library_id}))

    def set_current(self, library_id: str) -> LibraryInfo:
        """Выбор текущей библиотеки."""
        self.get(library_id)  # несуществующая — library.not_found

        def mutate(data: Any) -> None:
            data.current_library = library_id

        self._settings.update(mutate)
        for info in self.list_libraries():
            if info.id == library_id:
                return info
        raise CodeError(_error_body("library.not_found", {"id": library_id}))

    # --- Создание и подключение ---

    def create_library(self, path: Path, name: str | None = None) -> LibraryInfo:
        """Создаёт библиотеку со стартовым набором (5.2.7) и подключает её.

        Имя проверяется до любых файлов на диске: недопустимое имя не оставляет
        папку со стартовым набором; недоступный корень — кодированная ошибка.
        """
        path = _absolute(path)
        if path.exists() and not path.is_dir():
            raise CodeError(_error_body("library.path_invalid", {"path": str(path)}))
        if (path / MANIFEST_NAME).exists():
            raise CodeError(_error_body("library.already_exists", {"path": str(path)}))
        title = _valid_name(name if name is not None else path.name)
        try:
            create_starter_library(path, title=title, writer=atomic_write_bytes)
        except OSError as error:
            raise CodeError(
                _error_body("library.path_invalid", {"path": str(path)}, technical=_os_error(error))
            ) from error
        return self._attach(path, title)

    def attach_library(self, path: Path, name: str | None = None) -> LibraryInfo:
        """Подключает существующую библиотеку по манифесту `library.yaml` (FR-LIB-01)."""
        path = _absolute(path)
        manifest = path / MANIFEST_NAME
        if not manifest.is_file():
            raise CodeError(_error_body("library.manifest_missing", {"path": str(path)}))
        if name is None:
            try:
                node, _ = load_file(manifest)
            except YamlDecodeError as error:
                raise CodeError(
                    _error_body(
                        "library.manifest_invalid",
                        {"path": str(path)},
                        technical=error.message,
                    )
                ) from error
            except YamlReadError as error:
                raise CodeError(
                    _error_body(
                        "library.manifest_invalid",
                        {"path": str(path)},
                        details=[
                            Issue(
                                file=MANIFEST_NAME,
                                line=error.line,
                                column=error.column,
                                code="yaml.syntax",
                                params={"message": error.message},
                            )
                        ],
                    )
                ) from error
            except OSError as error:
                raise CodeError(
                    _error_body(
                        "file.unreadable",
                        {"file": MANIFEST_NAME},
                        technical=_os_error(error),
                    )
                ) from error
            raw_title = node.get("title")
            name = str(raw_title) if raw_title else path.name
        return self._attach(path, _valid_name(name))

    def rename_library(self, library_id: str, name: str) -> LibraryInfo:
        """Переименование в списке; имя хранится в настройках, не в манифесте."""
        title = _valid_name(name)
        self.get(library_id)  # несуществующая — library.not_found

        def mutate(data: Any) -> None:
            for item in data.libraries:
                if item.id == library_id:
                    item.name = title

        self._settings.update(mutate)
        library = self._libraries.get(library_id)
        if library is not None:
            library.name = title
        for info in self.list_libraries():
            if info.id == library_id:
                return info
        raise CodeError(_error_body("library.not_found", {"id": library_id}))

    def remove_library(self, library_id: str) -> None:
        """Убирает библиотеку из списка; файлы на диске не трогаются (FR-LIB-01)."""
        self.get(library_id)
        if len(self._settings.data.libraries) <= 1:
            raise CodeError(_error_body("library.last_one", {"id": library_id}))

        def mutate(data: Any) -> None:
            data.libraries = [item for item in data.libraries if item.id != library_id]

        self._settings.update(mutate)
        library = self._libraries.pop(library_id, None)
        if library is not None:
            library.watcher.stop()
        _logger.info("library detached: %s", library_id)

    # --- События изменений (публикацию в шину делает тот, кто подключает) ---

    def set_change_handler(self, handler: Callable[[LibraryChange], None]) -> None:
        """Подписка на `library.changed` для всех библиотек, включая будущие."""
        self._change_handlers.append(handler)
        for library in self._libraries.values():
            library.add_change_listener(handler)

    def start_watching(self) -> None:
        """Запускает таймеры внешних изменений всех библиотек (10.7.5)."""
        self._watching = True
        for item in self._settings.data.libraries:
            library = self._library_object(item.id, item.name, Path(item.path))
            library.watcher.snapshot()
            library.watcher.start(self._callback_for(item.id))

    def _callback_for(self, library_id: str) -> Callable[[list[FileChange]], None]:
        def callback(changes: list[FileChange]) -> None:
            self._dispatch(library_id, changes)

        return callback

    def stop_watching(self) -> None:
        self._watching = False
        for library in self._libraries.values():
            library.watcher.stop()

    def _dispatch(self, library_id: str, changes: list[FileChange]) -> None:
        library = self._libraries.get(library_id)
        if library is not None:
            library._notify(changes)

    # --- Внутреннее ---

    def _attach(self, path: Path, title: str) -> LibraryInfo:
        normalized = str(path)
        # Одна папка — одна запись в списке: пути сравниваются по реальному адресу,
        # чтобы 8.3-имена и junction не подключали каталог дважды. В списке остаётся
        # исходное написание.
        real = os.path.realpath(path)
        for item in self._settings.data.libraries:
            if os.path.realpath(item.path) == real:
                raise CodeError(_error_body("library.already_attached", {"path": normalized}))
        library_id = new_library_id()
        reference = LibraryRef(id=library_id, name=title, path=normalized)

        def mutate(data: Any) -> None:
            data.libraries.append(reference)
            if data.current_library is None:
                data.current_library = library_id

        try:
            self._settings.update(mutate)
        except OSError as error:
            raise CodeError(
                _error_body(
                    "library.path_invalid", {"path": normalized}, technical=_os_error(error)
                )
            ) from error
        _logger.info("library attached: %s at %s", library_id, normalized)
        if self._watching:
            # Библиотека, подключённая при работающем ядре, тоже следит за файлами
            # с момента подключения (10.7.5): событие не ждёт перезапуска ядра.
            library = self._library_object(library_id, title, path)
            library.watcher.start(self._callback_for(library_id))
        for info in self.list_libraries():
            if info.id == library_id:
                return info
        raise CodeError(_error_body("library.not_found", {"id": library_id}))

    def _library_object(self, library_id: str, name: str, root: Path) -> Library:
        library = self._libraries.get(library_id)
        if library is None:
            library = Library(library_id, name, root, known_tools=self._known_tools)
            # Состояние файлов снимается сразу: правки после подключения — это изменения.
            library.watcher.snapshot()
            for handler in self._change_handlers:
                library.add_change_listener(handler)
            self._libraries[library_id] = library
        return library


def _relative_path(kind: str, name: str | None) -> PurePosixPath:
    """Относительный путь документа: имя проходит строгий паттерн, вид известен."""
    if kind not in DIR_BY_KIND:
        raise CodeError(_error_body("file.kind_invalid", {"kind": kind}))
    if kind == "manifest":
        return PurePosixPath(MANIFEST_NAME)
    if name is None:
        raise CodeError(_error_body("file.not_found", {"kind": kind}))
    directory = DIR_BY_KIND[kind]
    if directory == ".":
        return PurePosixPath(MANIFEST_NAME)
    if re.fullmatch(DOCUMENT_NAME_PATTERN, name) is None:
        raise CodeError(_error_body(f"{kind}.name_invalid", {"name": name}))
    return PurePosixPath(directory) / f"{name}.yaml"


def _check_model_kind(kind: str) -> None:
    """Вид, для которого модели ещё нет (например, certificate), — кодированная ошибка."""
    if kind not in MODEL_BY_KIND:
        raise CodeError(
            _error_body(
                "file.kind_invalid",
                {"kind": kind},
                technical=f"kind {kind!r} has no document model yet",
            )
        )


# Каталоги документов с моделью, которые разрешено править как исходник текста.
_SOURCE_KINDS: dict[str, str] = {
    DIR_BY_KIND["image"]: "image",
    DIR_BY_KIND["group"]: "group",
    DIR_BY_KIND["provider"]: "provider",
    DIR_BY_KIND["store"]: "store",
}


def _source_document_kind(relative: PurePosixPath, relative_text: str) -> tuple[str, str | None]:
    """Вид и имя документа из пути: `library.yaml` — манифест, иные — из своего каталога."""
    if relative == PurePosixPath(MANIFEST_NAME):
        return "manifest", None
    parts = relative.parts
    kind = _SOURCE_KINDS.get(parts[0]) if len(parts) == 2 else None
    if kind is None or relative.suffix != ".yaml":
        raise CodeError(_error_body("file.kind_invalid", {"kind": relative_text}))
    name = relative.stem
    if re.fullmatch(DOCUMENT_NAME_PATTERN, name) is None:
        raise CodeError(_error_body(f"{kind}.name_invalid", {"name": name}))
    return kind, name


def _parse_source_text(content: str, relative: str) -> tuple[CommentedMap, YamlFormatting]:
    """Разбор текста исходника: синтаксис — `yaml.syntax`, не отображение — `schema.invalid`."""
    try:
        return load_bytes(content.encode("utf-8"))
    except YamlMultipleDocumentsError as error:
        raise CodeError(
            _error_body(
                "yaml.unsupported",
                {"file": relative, "reason": "multi_document"},
                technical=f"source of {relative} has more than one YAML document",
                hints=["yaml.source_roundtrip"],
            )
        ) from error
    except YamlDecodeError as error:
        raise CodeError(
            _error_body(
                "file.unreadable",
                {"file": relative},
                technical=error.message,
                details=[
                    Issue(
                        file=relative,
                        line=error.line,
                        column=error.column,
                        code="file.not_text",
                        params={"message": error.message},
                    )
                ],
            )
        ) from error
    except YamlReadError as error:
        if error.message in ("document is not a mapping", "document is empty"):
            raise CodeError(
                _error_body(
                    "file.unreadable",
                    {"file": relative},
                    technical=error.message,
                    details=[
                        Issue(
                            file=relative,
                            line=error.line,
                            column=error.column,
                            code="schema.invalid",
                            params={"reason": "not_mapping"},
                        )
                    ],
                )
            ) from error
        raise CodeError(
            _error_body(
                "file.unreadable",
                {"file": relative},
                technical=error.message,
                details=[
                    Issue(
                        file=relative,
                        line=error.line,
                        column=error.column,
                        code="yaml.syntax",
                        params={"message": error.message},
                    )
                ],
            )
        ) from error


def _parse_document(raw: bytes, relative: PurePosixPath) -> tuple[CommentedMap, YamlFormatting]:
    """Разбирает байты документа: вне UTF-8 — `file.not_text`, синтаксис — `file.unreadable`."""
    try:
        return load_bytes(raw)
    except YamlDecodeError as error:
        raise CodeError(
            _error_body(
                "file.not_text",
                {"file": str(relative)},
                technical=error.message,
                details=[
                    Issue(
                        file=str(relative),
                        line=error.line,
                        column=error.column,
                        code="file.not_text",
                        params={"message": error.message},
                    )
                ],
            )
        ) from error
    except YamlReadError as error:
        raise CodeError(
            _error_body(
                "file.unreadable",
                {"file": str(relative)},
                details=[
                    Issue(
                        file=str(relative),
                        line=error.line,
                        column=error.column,
                        code="yaml.syntax",
                        params={"message": error.message},
                    )
                ],
            )
        ) from error


def _os_error(error: OSError) -> str:
    """Технический текст файловой ошибки для журналов."""
    return f"{type(error).__name__}: {error}"


def _absolute(path: Path) -> Path:
    if not path.is_absolute():
        raise CodeError(_error_body("library.path_invalid", {"path": str(path)}))
    return path


def _valid_name(name: str) -> str:
    """Имя библиотеки: без управляющих символов и переводов строк, до 80 символов."""
    title = name.strip()
    controls = any(ord(ch) < 32 or ord(ch) == 127 or ch in "\x85\u2028\u2029" for ch in title)
    if not 1 <= len(title) <= LIBRARY_NAME_MAX_LENGTH or controls:
        raise CodeError(_error_body("library.name_invalid", {"name": name}))
    return title


def _error_body(
    code: str,
    params: Params,
    *,
    technical: str = "",
    details: list[Issue] | None = None,
    hints: list[str] | None = None,
) -> ErrorBody:
    return ErrorBody(
        code=code, params=params, technical=technical, details=details or [], hints=hints or []
    )


__all__ = [
    "MANIFEST_NAME",
    "DocumentSummary",
    "FileNode",
    "Library",
    "LibraryDocument",
    "LibraryInfo",
    "LibraryService",
    "SourceFile",
]
