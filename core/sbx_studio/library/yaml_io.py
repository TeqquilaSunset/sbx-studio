"""Чтение и запись YAML библиотеки с обратным кругом (разделы 10.7.2 и 10.7.4).

ruamel.yaml в режиме круга: комментарии, порядок ключей, кавычки и стиль блоков
сохраняются; длинные строки не переносятся; не-ASCII выводится без экранирования;
чтение в байтах, запись с тем же переводом строк (CRLF и LF не смешиваются).

В ruamel.yaml 0.19.1 rt-эмиттер пишет элементы блочных последовательностей на
колонке ключа (indentless); `IndentedSeqEmitter` возвращает обычное поведение —
элемент `- ` с отступом, как в ruamel 0.18. Для файлов в indentless-стиле
используется базовый эмиттер (стиль определяется при чтении).

Запись атомарная; предыдущая версия файла — в `.studio/history/`, хранятся
последние пять.
"""

from __future__ import annotations

import io
import logging
import re
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any

from ruamel.yaml import YAML
from ruamel.yaml.comments import CommentedMap, CommentedSeq
from ruamel.yaml.composer import ComposerError
from ruamel.yaml.emitter import RoundTripEmitter
from ruamel.yaml.error import YAMLError
from ruamel.yaml.scalarstring import ScalarString

from sbx_studio.shared.problems import Issue
from sbx_studio.store.atomic import atomic_write_bytes

HISTORY_LIMIT = 5

_logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class YamlFormatting:
    """Оформление исходного файла, которое нужно воспроизвести при записи."""

    newline: str = "\n"
    has_bom: bool = False
    explicit_start: bool = False
    keep_document_end: bool = False
    seq_indent: int = 2
    map_indent: int = 2
    indentless_seq: bool = False


NEW_FORMATTING = YamlFormatting()

_BOM = b"\xef\xbb\xbf"


class YamlReadError(Exception):
    """Ошибка чтения YAML: сообщение парсера с файлом, строкой и столбцом (FR-LIB-05)."""

    def __init__(self, message: str, line: int | None = None, column: int | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.line = line
        self.column = column


class YamlDecodeError(YamlReadError):
    """Файл не в UTF-8: декодирование не удалось; потребители дают `file.not_text`."""


class YamlMultipleDocumentsError(YamlReadError):
    """В файле больше одного документа: приложению нужен один документ на файл."""


class IndentedSeqEmitter(RoundTripEmitter):
    """rt-эмиттер ruamel 0.19 с отступом элементов блочных последовательностей.

    В 0.19.1 элементы пишутся на колонке ключа; здесь возвращено поведение
    ruamel 0.18: `key:` перевод строки, отступ, `- элемент`.
    """

    def expect_block_sequence(self) -> None:
        indentless = False
        if not self.mapping_context and not self.compact_seq_seq and self.column != 0:
            self.write_line_break()
        self.increase_indent(flow=False, sequence=True, indentless=indentless)
        self.state = self.expect_first_block_sequence_item

    def expect_scalar(self) -> None:
        # Скаляр элемента последовательности выравнивается на колонку тире+2,
        # а не на indent + best_map_indent (иначе лишние пробелы при отступе != 2).
        if (
            self.sequence_context
            and not self.flow_level
            and getattr(self.event, "style", None) not in ("|", ">")
        ):
            current = self.indent
            self.indents.append(current, True)
            if current is not None:
                self.indent = current + 2
            self.process_scalar()
            self.indent = self.indents.pop()
            self.state = self.states.pop()
            return
        super().expect_scalar()


def make_yaml(formatting: YamlFormatting) -> YAML:
    """Настроенный YAML в режиме круга по таблице 10.7.2."""
    yaml = YAML()
    yaml.preserve_quotes = True
    yaml.width = 10**6
    yaml.allow_unicode = True
    yaml.explicit_start = formatting.explicit_start
    yaml.map_indent = formatting.map_indent
    if not formatting.indentless_seq:
        yaml.sequence_indent = formatting.seq_indent
        yaml.Emitter = IndentedSeqEmitter
    return yaml


def has_mixed_newlines(raw: bytes) -> bool:
    """Истинно, если в файле больше одного вида перевода строки — круг не воспроизводит."""
    crlf = raw.count(b"\r\n")
    lone_lf = raw.count(b"\n") - crlf
    lone_cr = raw.count(b"\r") - crlf
    kinds = (crlf > 0) + (lone_lf > 0) + (lone_cr > 0)
    return kinds > 1


def formatting_from_bytes(raw: bytes) -> YamlFormatting:
    """Определяет оформление файла: перевод строк, BOM, маркеры, отступы."""
    text = raw.decode("utf-8-sig")
    newline = "\r\n" if "\r\n" in text else "\n"
    explicit_start = _has_explicit_start(text)
    keep_document_end = text.rstrip("\r\n").endswith("...")
    seq_indent, indentless = _detect_sequence_style(text)
    map_indent = _detect_map_indent(text)
    return YamlFormatting(
        newline=newline,
        has_bom=raw.startswith(_BOM),
        explicit_start=explicit_start,
        keep_document_end=keep_document_end,
        seq_indent=seq_indent,
        map_indent=map_indent,
        indentless_seq=indentless,
    )


def load_file(path: Path) -> tuple[CommentedMap, YamlFormatting]:
    """Читает файл YAML в байтах и возвращает дерево узлов с его оформлением.

    Чтение одно: декодирование и оформление определяются по одним и тем же байтам;
    файл вне UTF-8 даёт YamlDecodeError, как и весь разбор в `load_bytes`.
    """
    raw = path.read_bytes()
    return load_bytes(raw)


def load_bytes(
    raw: bytes, formatting: YamlFormatting | None = None
) -> tuple[CommentedMap, YamlFormatting]:
    """Разбирает байты YAML; синтаксическая ошибка даёт YamlReadError со строкой и столбцом.

    Файл вне UTF-8 — тоже YamlReadError (подкласс YamlDecodeError): один испорченный
    файл не должен ронять список, проверку и удаление (10.7.3).
    """
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise YamlDecodeError(
            f"file is not valid UTF-8: {error.reason} at byte {error.start}", 1, 1
        ) from error
    if formatting is None:
        formatting = formatting_from_bytes(raw)
    yaml = make_yaml(formatting)
    try:
        node = yaml.load(text)
    except YAMLError as error:
        mark = getattr(error, "problem_mark", None)
        if mark is None:
            mark = getattr(error, "context_mark", None)
        message = str(error.problem if hasattr(error, "problem") else error)
        if isinstance(error, ComposerError) and getattr(error, "context", None) == (
            "expected a single document in the stream"
        ):
            raise YamlMultipleDocumentsError(
                message,
                mark.line + 1 if mark is not None else None,
                mark.column + 1 if mark is not None else None,
            ) from error
        if mark is not None:
            raise YamlReadError(message, mark.line + 1, mark.column + 1) from error
        raise YamlReadError(str(error)) from error
    if node is None:
        raise YamlReadError("document is empty", 1, 1)
    if not isinstance(node, CommentedMap):
        raise YamlReadError("document is not a mapping", 1, 1)
    return node, formatting


def dump_bytes(node: CommentedMap, formatting: YamlFormatting) -> bytes:
    """Собирает байты файла: тот же перевод строк, тот же BOM, без переноса строк."""
    yaml = make_yaml(formatting)
    buffer = io.StringIO()
    yaml.dump(node, buffer)
    text = buffer.getvalue()
    if not formatting.keep_document_end and text.endswith("...\n"):
        # Маркер конца документа, добавленный эмиттером после `|+`, в исходнике не был.
        text = text[:-4]
    text = text.replace("\r\n", "\n").replace("\n", formatting.newline)
    data = text.encode("utf-8")
    if formatting.has_bom:
        data = _BOM + data
    return data


def round_trip_equal(dumped: bytes, original: bytes) -> bool:
    """Воспроизводит ли запись прочитанный исходник.

    Расхождение допускается одно — перевод строки в конце файла: его отсутствие
    не конструкция вне круга, запись просто добавляет его.
    """
    if dumped == original:
        return True
    stripped = dumped.rstrip(b"\r\n")
    return stripped == original.rstrip(b"\r\n") and (
        len(dumped) == len(stripped) or dumped.endswith((b"\n", b"\r\n"))
    )


def save_document(
    root: Path,
    relative: PurePosixPath,
    node: CommentedMap,
    formatting: YamlFormatting,
    *,
    warnings: list[Issue] | None = None,
) -> bool:
    """Атомарно заменяет файл; предыдущая версия — в `.studio/history/` (10.7.4).

    Возвращает истину, если файл изменился; неизменённый документ не пишется.
    Ротация истории выполняется после успешной записи: иначе падение записи
    оставило бы текущую версию в истории как «предыдущую». Сбой самой истории
    уже после сохранённого документа не роняет запись — журналируется и (если
    передан список предупреждений) даёт предупреждение `library.history_failed`.
    """
    path = root.joinpath(*relative.parts)
    data = dump_bytes(node, formatting)
    previous: bytes | None = None
    if path.exists():
        current = path.read_bytes()
        if current == data:
            return False
        previous = current
    atomic_write_bytes(path, data)
    if previous is not None:
        try:
            save_history(root, relative, previous)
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
    return True


def save_history(root: Path, relative: PurePosixPath, current: bytes) -> None:
    directory = root / ".studio" / "history" / Path(*relative.parts).parent
    directory.mkdir(parents=True, exist_ok=True)
    name = relative.name
    # 4 -> 5, 3 -> 4, ..., 1 -> 2; самая старая (5) стирается; текущая становится 1.
    oldest = directory / f"{name}.{HISTORY_LIMIT}"
    oldest.unlink(missing_ok=True)
    for number in range(HISTORY_LIMIT - 1, 0, -1):
        source = directory / f"{name}.{number}"
        if source.exists():
            source.rename(directory / f"{name}.{number + 1}")
    (directory / f"{name}.1").write_bytes(current)


def new_map(data: dict[str, Any]) -> CommentedMap:
    """Строит дерево узлов из словаря; None-значения не пишутся (необязательные поля)."""
    node = CommentedMap()
    for key, value in data.items():
        if value is None:
            continue
        node[key] = _new_value(value)
    return node


def _new_value(value: object) -> object:
    if isinstance(value, dict):
        return new_map(value)
    if isinstance(value, (list, tuple)):
        seq = CommentedSeq()
        for item in value:
            if item is None:
                continue
            seq.append(_new_value(item))
        return seq
    return value


def merge_map(node: CommentedMap, data: dict[str, Any]) -> None:
    """Вливает словарь в существующее дерево, сохраняя комментарии (10.7.4).

    Ключи, исчезнувшие из словаря, удаляются; значения обновляются; вложенные
    отображения сливаются рекурсивно; неизменённые значения и списки остаются
    как были (с комментариями у элементов).
    """
    for key in list(node.keys()):
        if key not in data:
            del node[key]
    for key, value in data.items():
        if value is None:
            if key in node:
                del node[key]
            continue
        existing = node.get(key)
        if isinstance(value, dict) and isinstance(existing, CommentedMap):
            merge_map(existing, value)
            continue
        if isinstance(value, (list, tuple)) and isinstance(existing, CommentedSeq):
            if to_plain(existing) == to_plain(_new_value(value)):
                continue
            if len(existing) == len(value):
                # Равная длина: элементы правятся на месте, стиль и комментарии сохраняются.
                for index, item in enumerate(value):
                    item_existing = existing[index]
                    if to_plain(item_existing) == to_plain(item):
                        continue
                    existing[index] = _keep_style(item_existing, _new_value(item))
                continue
            # Список перестраивается целиком; комментарии у элементов не сохраняются.
        if to_plain(existing) == to_plain(value):
            continue
        node[key] = _keep_style(existing, _new_value(value))


def replace_values(node: CommentedMap, data: dict[str, Any]) -> None:
    """Заменяет значения перечисленных ключей верхнего уровня, сохраняя стиль кавычек.

    В отличие от `merge_map`, остальные ключи и их порядок не трогаются: нужен
    для копии документа, где меняется только несколько полей (10.7.4).
    """
    for key, value in data.items():
        existing = node.get(key)
        if value is None:
            node.pop(key, None)
            continue
        if to_plain(existing) == to_plain(value):
            continue
        node[key] = _keep_style(existing, _new_value(value))


def to_plain(value: object) -> object:
    """Приводит узел ruamel к обычным dict/list/str для сравнения и передачи в модели."""
    if isinstance(value, dict):
        return {str(key): to_plain(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [to_plain(item) for item in value]
    if isinstance(value, str):
        return str(value)
    return value


def _keep_style(existing: object, value: object) -> object:
    """Строке-замене сохраняет стиль кавычек исходного значения."""
    if (
        isinstance(existing, ScalarString)
        and isinstance(value, str)
        and not isinstance(value, ScalarString)
    ):
        return type(existing)(value)
    return value


def _has_explicit_start(text: str) -> bool:
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        return line.startswith("---")
    return False


def _detect_sequence_style(text: str) -> tuple[int, bool]:
    """Сдвиг элементов списков относительно ключа; 0 — indentless-стиль исходника."""
    lines = text.splitlines()
    for index, line in enumerate(lines):
        match = re.match(r"^( *)- ", line)
        if match is None:
            continue
        item_indent = len(match.group(1))
        for previous in reversed(lines[:index]):
            if not previous.strip() or previous.lstrip().startswith("#"):
                continue
            key_indent = len(previous) - len(previous.lstrip(" "))
            if key_indent < item_indent:
                return item_indent - key_indent, False
            if key_indent == item_indent:
                return 0, True
    return 2, False


def _detect_map_indent(text: str) -> int:
    indent = None
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith(("#", "- ")):
            continue
        match = re.match(r"^( +)[^:\s][^:]*:(\s|$)", line)
        if match is not None:
            width = len(match.group(1))
            if indent is None or width < indent:
                indent = width
    return indent if indent is not None and 1 <= indent <= 9 else 2
