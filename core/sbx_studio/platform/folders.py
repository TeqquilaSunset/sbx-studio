"""Облачные и сетевые папки: вид синхронизируемого хранилища по пути (T-3.5.1, FR-DST-04).

Чистые функции без обращения к диску: путь разбирается на сегменты, сегмент
сравнивается с началом известного имени папки без учёта регистра. Сетевой
UNC-путь (`\\\\сервер\\ресурс` или `//сервер/ресурс`) определяется до разбора
сегментов.
"""

from __future__ import annotations

import re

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


__all__ = ["synced_folder_kind"]
