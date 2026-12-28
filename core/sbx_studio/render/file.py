"""Файл кита для предпросмотра рендера (FR-IMG-07, T-3.13.88).

Модель ответа маршрута `GET /images/{id}/render/file` и разбор содержания:
путь — только относительный POSIX внутри каталога кита; двоичный файл отдаётся
без содержания; текст читается в UTF-8 с заменой нечитаемых байтов и
обрезается по границе строки на пределе 256 КиБ.
"""

from __future__ import annotations

from pathlib import Path, PurePosixPath

from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody

#: Предел отдаваемого содержания файла — 256 КиБ.
MAX_CONTENT_BYTES = 256 * 1024
#: Столько первых байт проверяются на двоичность (байт 0x00).
BINARY_SNIFF_BYTES = 8 * 1024


class RenderFile(CamelModel):
    """Файл кита в предпросмотре рендера: путь, содержание и признаки обрезки и двоичности."""

    path: str
    content: str
    truncated: bool
    binary: bool


def resolve_kit_file(kit_dir: Path, relative: str) -> tuple[str, Path]:
    """Путь внутри каталога кита по относительному POSIX-пути; выход за пределы — ошибка 400.

    Путь не должен быть абсолютным, содержать обратный слеш, пустые части, `.` или
    `..`; после разбора итоговый путь обязан остаться внутри каталога кита — та же
    проверка границ, что у чтения файлов библиотеки (`LibraryService.resolve_path`).
    """
    if not relative or relative.startswith("/") or "\\" in relative or "\x00" in relative:
        raise _invalid_path(relative)
    parts = relative.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise _invalid_path(relative)
    # Буква диска Windows (`C:/...`) — абсолютный путь, хотя POSIX-разбор его не ловит.
    if len(parts[0]) >= 2 and parts[0][1] == ":" and parts[0][0].isalpha():
        raise _invalid_path(relative)
    candidate = PurePosixPath(*parts)
    if candidate.is_absolute() or ".." in candidate.parts:
        raise _invalid_path(relative)
    resolved = (kit_dir / Path(*candidate.parts)).resolve()
    try:
        resolved.relative_to(kit_dir.resolve())
    except ValueError as error:
        raise _invalid_path(relative) from error
    return candidate.as_posix(), resolved


def decode_render_file(path: str, data: bytes, *, truncated: bool) -> RenderFile:
    """Содержание файла кита: двоичный — пустое, текст — UTF-8 с заменой и обрезкой по строке."""
    if b"\x00" in data[:BINARY_SNIFF_BYTES]:
        return RenderFile(path=path, content="", truncated=False, binary=True)
    text = data.decode("utf-8", errors="replace")
    if truncated:
        # Последняя, недописанная строка не отдаётся: обрезка по границе строки.
        cut = text.rfind("\n")
        if cut >= 0:
            text = text[: cut + 1]
    return RenderFile(path=path, content=text, truncated=truncated, binary=False)


def _invalid_path(relative: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="render.file_path_invalid",
            params={"path": relative},
            technical=f"kit file path is invalid: {relative!r}",
        )
    )


__all__ = [
    "BINARY_SNIFF_BYTES",
    "MAX_CONTENT_BYTES",
    "RenderFile",
    "decode_render_file",
    "resolve_kit_file",
]
