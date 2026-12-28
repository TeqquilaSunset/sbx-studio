"""Паспорт и файл контрольной суммы тара (5.2.6, 5.9.1, FR-DST-02/03).

Паспорт — JSON-документ UTF-8 рядом с таром: `<имя>-<версия>.txt`; сумма —
файл `<имя>-<версия>.tar.sha256` в формате `sha256sum` (одна строка
`<hex>  <имя-файла>`). Запись — атомарная (`store/atomic.py`).
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
from collections.abc import Sequence
from pathlib import Path

from sbx_studio.library.models import IMAGE_VERSION_PATTERN
from sbx_studio.pipeline.models import TarPassport
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.atomic import atomic_write_bytes, to_json_bytes

_logger = logging.getLogger(__name__)

#: Размер блока чтения при вычислении суммы тара (1 МиБ).
SHA256_CHUNK_BYTES = 1024 * 1024
#: Версия схемы паспорта (5.9.1).
PASSPORT_SCHEMA = 1

_CHECKSUM_RE = re.compile(r"([0-9a-fA-F]{64})(?=\s|$)")


def checksum_path_for(tar_path: Path) -> Path:
    """Путь файла суммы рядом с таром: `<тар>.sha256`."""
    return tar_path.with_name(tar_path.name + ".sha256")


def passport_path_for(tar_path: Path) -> Path:
    """Путь паспорта рядом с таром: имя тара без `.tar` плюс `.txt`."""
    name = tar_path.name
    base = name[:-4] if name.endswith(".tar") else name
    return tar_path.with_name(base + ".txt")


def parse_tar_name(name: str) -> tuple[str, str] | None:
    """Имя файла тара `<имя>-<версия>.tar` → `(имя, версия)`; иначе None."""
    if not name.endswith(".tar"):
        return None
    stem = name[:-4]
    image, sep, version = stem.rpartition("-")
    if not sep or not image or re.fullmatch(IMAGE_VERSION_PATTERN, version) is None:
        return None
    return image, version


def file_sha256(path: Path, *, chunk_size: int = SHA256_CHUNK_BYTES) -> str:
    """Сумма sha256 файла; чтение блоками, по умолчанию по 1 МиБ."""
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while True:
            block = stream.read(chunk_size)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest()


def read_checksum(path: Path) -> str | None:
    """Первое поле файла суммы (hex sha256); файла нет или он битый — None."""
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        return None
    match = _CHECKSUM_RE.search(text)
    return match.group(1).lower() if match is not None else None


def write_checksum(path: Path, digest: str, filename: str) -> None:
    """Атомарно пишет файл суммы: одна строка `<hex>  <имя-файла>`."""
    payload = f"{digest}  {filename}\n".encode()
    atomic_write_bytes(path, payload)


def read_passport(path: Path) -> TarPassport | None:
    """Паспорт из файла; файла нет или документ битый — None."""
    try:
        return TarPassport.model_validate_json(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, ValueError):
        return None


def write_passport(
    path: Path,
    passport: TarPassport,
    *,
    scrubber: SecretScrubber | None = None,
) -> None:
    """Атомарно пишет паспорт JSON в UTF-8; значения ключей скрываются фильтром."""
    text = to_json_bytes(passport).decode("utf-8")
    if scrubber is not None:
        text = scrubber.hide(text)
    atomic_write_bytes(path, text.encode("utf-8"))


class ReplaceFailed(Exception):
    """Сбой групповой замены файлов: стадия, цель и причина ОС."""

    def __init__(self, stage: str, target: Path, error: OSError) -> None:
        super().__init__(f"cannot replace {target.name} at stage {stage}: {type(error).__name__}")
        self.stage = stage
        self.target = target
        self.error = error


def backup_path_for(path: Path) -> Path:
    """Путь резервной копии файла комплекта рядом с ним: `<имя>.bak`."""
    return path.with_name(path.name + ".bak")


def replace_with_backups(replacements: Sequence[tuple[Path, Path, str]]) -> None:
    """Заменяет группу файлов вместе: прежние — в ``*.bak``, при сбое — откат.

    ``replacements`` — тройки ``(временный_файл, цель, стадия)``. Все новые файлы
    обязаны быть готовы до вызова. Прежние цели переименовываются в резервные
    копии по одной; при сбое замены любого файла уже заменённые возвращаются из
    копий (новые без прежней копии удаляются), затем поднимается
    ``ReplaceFailed``. После успеха копии удаляются.
    """
    done: list[tuple[Path, Path | None]] = []
    for source, target, stage in replacements:
        backup: Path | None = None
        try:
            if target.exists():
                backup = backup_path_for(target)
                os.replace(target, backup)
            os.replace(source, target)
        except OSError as error:
            _restore_replacements(done)
            if backup is not None and backup.exists() and not target.exists():
                try:
                    os.replace(backup, target)
                except OSError as restore_error:
                    _logger.warning(
                        "cannot restore %s after failed replace: %s",
                        target.name,
                        type(restore_error).__name__,
                    )
            raise ReplaceFailed(stage, target, error) from error
        done.append((target, backup))
    for _, backup in done:
        if backup is None:
            continue
        try:
            backup.unlink(missing_ok=True)
        except OSError as error:
            _logger.warning("cannot remove backup %s: %s", backup.name, type(error).__name__)


def _restore_replacements(done: Sequence[tuple[Path, Path | None]]) -> None:
    """Возвращает уже заменённые файлы из резервных копий в обратном порядке."""
    for target, backup in reversed(done):
        try:
            if backup is not None and backup.exists():
                os.replace(backup, target)
            else:
                target.unlink(missing_ok=True)
        except OSError as error:
            _logger.warning("cannot roll back %s: %s", target.name, type(error).__name__)


__all__ = [
    "PASSPORT_SCHEMA",
    "SHA256_CHUNK_BYTES",
    "ReplaceFailed",
    "backup_path_for",
    "checksum_path_for",
    "file_sha256",
    "parse_tar_name",
    "passport_path_for",
    "read_checksum",
    "read_passport",
    "replace_with_backups",
    "write_checksum",
    "write_passport",
]
