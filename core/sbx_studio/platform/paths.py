"""Платформенное: длинные пути, UNC и диски — для браузера каталогов (FR-SBX-03).

NFR-CMP-04: пути с кириллицей, пробелами и длиной более 260 символов работают.
"""

from __future__ import annotations

import os
import re
from pathlib import Path

EXTENDED_PREFIX = "\\\\?\\"
UNC_EXTENDED_PREFIX = "\\\\?\\UNC\\"

# Коды ошибок Windows, означающие «не найдено»; остальное считается отказом в доступе.
# 161 — несуществующий путь, 267 — каталог не является каталогом (например, это файл).
NOT_FOUND_WINERRORS = frozenset({2, 3, 161, 267})


def long_path(path: str | Path) -> str:
    """Добавляет префикс `\\?\\`, чтобы обойти предел 260 символов (NFR-CMP-04)."""
    text = str(path)
    if os.name != "nt" or text.startswith(EXTENDED_PREFIX):
        return text
    absolute = os.path.abspath(text)
    if absolute.startswith("\\\\"):
        return UNC_EXTENDED_PREFIX + absolute[2:]
    return EXTENDED_PREFIX + absolute


def display_path(path: str | Path) -> str:
    """Абсолютный путь в обычной форме, без служебного префикса."""
    text = str(path)
    if text.startswith(UNC_EXTENDED_PREFIX):
        text = "\\\\" + text[len(UNC_EXTENDED_PREFIX) :]
    elif text.startswith(EXTENDED_PREFIX):
        text = text[len(EXTENDED_PREFIX) :]
    return os.path.abspath(text)


def list_drives() -> list[str]:
    """Диски системы, включая сетевые и сменные; на Windows — через GetLogicalDriveStringsW."""
    if os.name != "nt":
        return ["/"] if Path("/").is_dir() else []
    import ctypes

    kernel32 = ctypes.windll.kernel32
    buffer = ctypes.create_unicode_buffer(1024)
    length = kernel32.GetLogicalDriveStringsW(1023, buffer)
    if not 0 < length < 1024:
        return []
    joined = "".join(buffer[:length])  # срез широкого буфера, разделитель — NUL
    return [item for item in joined.split("\x00") if item]


def os_error_code(error: OSError) -> str:
    """Кодированная ошибка ОС: наружу попадает код, а не системный текст."""
    winerror = getattr(error, "winerror", None)
    if isinstance(error, FileNotFoundError) or (winerror in NOT_FOUND_WINERRORS):
        return "browse.not_found"
    return "browse.access_denied"


def mask_home(text: str, home: Path | None = None) -> str:
    """Заменяет домашний каталог пользователя на `%USERPROFILE%` (FR-IMG-18).

    Понимает оба разделителя и на Windows сравнивает без учёта регистра;
    после каталога требуется граница пути, чтобы не задеть чужой префикс.
    """
    if not text:
        return text
    root = Path.home() if home is None else home
    raw = str(root).rstrip("\\/")
    segments = [part for part in re.split(r"[\\/]+", raw) if part]
    if not segments:
        return text
    pattern = r"[\\/]+".join(re.escape(part) for part in segments)
    flags = re.IGNORECASE if os.name == "nt" else 0
    regex = re.compile(pattern + r"(?![A-Za-z0-9_.-])", flags)
    return regex.sub("%USERPROFILE%", text)
