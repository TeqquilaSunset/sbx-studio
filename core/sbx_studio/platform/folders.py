"""Облачные и сетевые папки: вид синхронизируемого хранилища по пути (T-3.5.1, FR-DST-04).

Чистые функции разбора пути без обращения к диску: путь разбирается на
сегменты, сегмент сравнивается с началом известного имени папки без учёта
регистра. Сетевой UNC-путь (`\\\\сервер\\ресурс` или `//сервер/ресурс`)
определяется до разбора сегментов. Здесь же — платформенные помощники выбора
папки: папка загрузок пользователя для предложенного места сохранения
(диагностический архив, FR-DIA-09) и проверка права записи в папку.
"""

from __future__ import annotations

import re
from pathlib import Path

#: Известные облачные папки: начало имени сегмента (нижний регистр) → вид.
_SYNCED_SEGMENTS: tuple[tuple[str, str], ...] = (
    ("google drive", "google_drive"),
    ("yandex.disk", "yandex_disk"),
    ("onedrive", "onedrive"),
    ("dropbox", "dropbox"),
    ("nextcloud", "nextcloud"),
    ("icloud~", "icloud_drive"),
    ("icloud", "icloud_drive"),
    ("box", "box"),
    ("mega", "mega"),
)

_PATH_SPLIT = re.compile(r"[\\/]+")


def synced_folder_kind(path: str) -> str | None:
    """Вид облачной или сетевой папки по пути; обычная папка — None.

    Сегменты пути сравниваются без учёта регистра с началом известных имён
    (`OneDrive`, `OneDrive - Company`, `Google Drive`, `iCloudDrive`). Сетевой
    UNC-путь — `network`.
    """
    if path.startswith(("\\\\", "//")):
        return "network"
    for segment in _PATH_SPLIT.split(path):
        lowered = segment.strip().lower()
        if not lowered:
            continue
        for prefix, kind in _SYNCED_SEGMENTS:
            if lowered.startswith(prefix):
                return kind
    return None


# --- предложенная папка сохранения и проверка записи (FR-DIA-09, T-3.6.7) -----


def downloads_dir() -> Path:
    """Папка загрузок пользователя, если она есть; иначе домашний каталог.

    Предложенное место сохранения диагностического архива: пути знает ядро,
    не интерфейс (10.50).
    """
    home = Path.home()
    downloads = home / "Downloads"
    return downloads if downloads.is_dir() else home


def dir_writable(path: Path) -> bool:
    """Право записи в существующую папку: пробное создание и удаление файла.

    ``os.access`` на Windows отвечает и за каталоги без атрибута «только
    чтение», поэтому проверка делается фактической пробой.
    """
    try:
        probe = path / "sbx-studio-write-probe.tmp"
        with open(probe, "w", encoding="utf-8"):
            pass
        probe.unlink()
    except OSError:
        return False
    return True


__all__ = ["dir_writable", "downloads_dir", "synced_folder_kind"]
