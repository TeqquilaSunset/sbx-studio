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
`file.not_text`, `image.name_invalid`.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any

from pydantic import Field, ValidationError
from ruamel.yaml.comments import CommentedMap

from sbx_studio.library.models import IMAGE_NAME_PATTERN, Image, Provider, Store
from sbx_studio.library.refs import DocumentRef, ReferenceIndex, collect_references
from sbx_studio.library.validate import (
    DIR_BY_KIND,
    KNOWN_TOOLS,
    MODEL_BY_KIND,
    ValidationResult,
    validate_document,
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
    YamlFormatting,
    YamlReadError,
    load_file,
    merge_map,
    new_map,
    save_document,
    save_history,
    to_plain,
)
from sbx_studio.shared.models import CamelModel, format_utc
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.text import Params
from sbx_studio.store.atomic import atomic_write_bytes
from sbx_studio.store.settings import LibraryRef, SettingsStore, new_library_id

_logger = logging.getLogger(__name__)

MANIFEST_NAME = "library.yaml"
GITIGNORE_CONTENT = ".studio/\n"
DOCUMENT_KINDS: tuple[str, ...] = ("group", "provider", "image", "store", "certificate")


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

    def read_document(self, kind: str, name: str | None) -> LibraryDocument:
        """Читает документ; перед чтением проверяет внешние изменения (10.7.5)."""
        self.check_external_changes()
        relative = _relative_path(kind, name)
        path = self.root.joinpath(*relative.parts)
        if not path.is_file():
            raise CodeError(_error_body("file.not_found", {"file": str(relative)}))
        raw = path.read_bytes()
        try:
            node, formatting = load_file(path)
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
        stat = path.stat()
        return LibraryDocument(
            relative=relative,
            node=node,
            formatting=formatting,
            model=model,
            hash=content_hash(raw),
            modified_at=format_utc(datetime.fromtimestamp(stat.st_mtime, tz=UTC)),
        )

    def list_documents(self, kind: str) -> list[DocumentSummary]:
        """Список документов каталога: идентификатор, название, хеш, время."""
        summaries: list[DocumentSummary] = []
        folder = self.root / DIR_BY_KIND[kind]
        if not folder.is_dir():
            return summaries
        for path in sorted(folder.glob("*.pem" if kind == "certificate" else "*.yaml")):
            stat = path.stat()
            hash_value = content_hash(path.read_bytes())
            modified = format_utc(datetime.fromtimestamp(stat.st_mtime, tz=UTC))
            title = path.stem
            if kind != "certificate":
                try:
                    document = self.read_document(kind, path.stem)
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
        """Число сущностей по видам — для карточки библиотеки."""
        result: dict[str, int] = {}
        for kind, directory in DIR_BY_KIND.items():
            folder = self.root if directory == "." else self.root / directory
            pattern = "*.pem" if kind == "certificate" else "*.yaml"
            result[kind] = len(list(folder.glob(pattern))) if folder.is_dir() else 0
        return result

    def files_tree(self) -> FileNode:
        """Дерево файлов библиотеки без генерируемого `.studio/` и скрытых каталогов."""
        return self._tree(self.root, "")

    def _tree(self, folder: Path, prefix: str) -> FileNode:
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
                children.append(self._tree(entry, f"{relative}/"))
            elif entry.is_file():
                children.append(FileNode(name=entry.name, path=relative, kind="file"))
        name = folder.name or self.root.name
        return FileNode(name=name, path=prefix.rstrip("/") or ".", kind="dir", children=children)

    def source(self, relative: str) -> SourceFile:
        """Исходник файла по относительному пути; путь не выходит за пределы библиотеки."""
        path = self.resolve_path(relative)
        if not path.is_file():
            raise CodeError(_error_body("file.not_found", {"file": relative}))
        raw = path.read_bytes()
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError as error:
            raise CodeError(_error_body("file.not_text", {"file": relative})) from error
        stat = path.stat()
        return SourceFile(
            path=PurePosixPath(relative).as_posix(),
            content=text,
            hash=content_hash(raw),
            modified_at=format_utc(datetime.fromtimestamp(stat.st_mtime, tz=UTC)),
        )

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

    # --- Запись и удаление ---

    def write_document(
        self, kind: str, name: str | None, data: dict[str, Any], base_hash: str | None
    ) -> LibraryDocument:
        """Сохраняет документ формы: проверка, вливание с сохранением комментариев (10.7.4)."""
        relative = _relative_path(kind, name)
        path = self.root.joinpath(*relative.parts)
        formatting = NEW_FORMATTING
        node: CommentedMap
        if path.is_file():
            current_hash = content_hash(path.read_bytes())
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
            node, formatting = load_file(path)
            merge_map(node, data)
        else:
            node = new_map(data)
        issues = validate_document(kind, name, node)
        if issues:
            raise CodeError(
                _error_body("library.validation_failed", {"file": str(relative)}, details=issues)
            )
        save_document(self.root, relative, node, formatting)
        return self.read_document(kind, name)

    def delete_document(self, kind: str, name: str) -> None:
        """Удаляет файл документа; предыдущая версия остаётся в истории (10.7.4)."""
        relative = _relative_path(kind, name)
        path = self.root.joinpath(*relative.parts)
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
        save_history(self.root, relative, path.read_bytes())
        path.unlink()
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
        """Создаёт библиотеку со стартовым набором (5.2.7) и подключает её."""
        path = _absolute(path)
        if path.exists() and not path.is_dir():
            raise CodeError(_error_body("library.path_invalid", {"path": str(path)}))
        if (path / MANIFEST_NAME).exists():
            raise CodeError(_error_body("library.already_exists", {"path": str(path)}))
        title = _valid_name(name if name is not None else path.name)
        _write_starter_set(path, title)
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
        for item in self._settings.data.libraries:
            if Path(item.path) == path:
                raise CodeError(_error_body("library.already_attached", {"path": normalized}))
        library_id = new_library_id()
        reference = LibraryRef(id=library_id, name=title, path=normalized)

        def mutate(data: Any) -> None:
            data.libraries.append(reference)
            if data.current_library is None:
                data.current_library = library_id

        self._settings.update(mutate)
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


def _write_starter_set(path: Path, title: str) -> None:
    """Стартовый набор (5.2.7): манифест, группа opencode, образ opencode, .gitignore."""
    path.mkdir(parents=True, exist_ok=True)
    (path / DIR_BY_KIND["group"]).mkdir(exist_ok=True)
    (path / DIR_BY_KIND["image"]).mkdir(exist_ok=True)
    files: dict[Path, bytes] = {
        path / MANIFEST_NAME: (
            "# Манифест библиотеки образов.\n"
            "# Имя файла без расширения — идентификатор сущности (модель данных, 5.2).\n"
            "schema: 1\n"
            f"title: {title}\n"
        ).encode(),
        path / DIR_BY_KIND["group"] / "opencode.yaml": (
            "# Сетевая группа агента OpenCode: сайт и каталог моделей.\n"
            "# Хосты — домены, шаблоны одним уровнем, с портом или без (модель данных, 5.2.2).\n"
            "schema: 1\n"
            'title: "OpenCode"\n'
            "comment: >\n"
            "  Сайт и каталог моделей агента: документация, выпуски, список моделей.\n"
            "hosts:\n"
            "  - opencode.ai:443\n"
            '  - "*.opencode.ai:443"\n'
            "  - models.dev:443\n"
            '  - "*.models.dev:443"\n'
            "probe: https://opencode.ai\n"
        ).encode(),
        path / DIR_BY_KIND["image"] / "opencode.yaml": (
            "# Образ с агентом OpenCode — стартовый набор (модель данных, 5.2.7).\n"
            "# Агент без инструментов; инструменты добавляются списком по порядку.\n"
            "schema: 1\n"
            'title: "OpenCode"\n'
            'version: "0.1.0"\n'
            "agent:\n"
            "  kind: opencode\n"
            "network:\n"
            "  groups:\n"
            "    - opencode\n"
            "server:\n"
            "  autostart: true\n"
            "  port: 4096\n"
        ).encode(),
        path / ".gitignore": GITIGNORE_CONTENT.encode("utf-8"),
    }
    for target, data in files.items():
        atomic_write_bytes(target, data)


def _relative_path(kind: str, name: str | None) -> PurePosixPath:
    if kind == "manifest":
        return PurePosixPath(MANIFEST_NAME)
    if name is None:
        raise CodeError(_error_body("file.not_found", {"kind": kind}))
    directory = DIR_BY_KIND[kind]
    if directory == ".":
        return PurePosixPath(MANIFEST_NAME)
    if kind == "image" and re.fullmatch(IMAGE_NAME_PATTERN, name) is None:
        raise CodeError(_error_body("image.name_invalid", {"name": name}))
    return PurePosixPath(directory) / f"{name}.yaml"


def _absolute(path: Path) -> Path:
    if not path.is_absolute():
        raise CodeError(_error_body("library.path_invalid", {"path": str(path)}))
    return path


def _valid_name(name: str) -> str:
    title = name.strip()
    if not 1 <= len(title) <= 120:
        raise CodeError(_error_body("library.name_invalid", {"name": name}))
    return title


def _error_body(
    code: str, params: Params, *, technical: str = "", details: list[Issue] | None = None
) -> ErrorBody:
    return ErrorBody(code=code, params=params, technical=technical, details=details or [])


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
