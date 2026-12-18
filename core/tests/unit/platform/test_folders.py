"""Вид облачной или сетевой папки по пути: таблица случаев и UNC (T-3.5.1)."""

from __future__ import annotations

import pytest

from sbx_studio.platform.folders import synced_folder_kind


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        (r"C:\Users\alice\OneDrive\dist", "onedrive"),
        (r"C:\Users\alice\OneDrive - Company\Desktop\dist", "onedrive"),
        (r"D:\dropbox\release", "dropbox"),
        (r"C:\Users\alice\Dropbox (Personal)\dist", "dropbox"),
        (r"C:\Users\alice\Google Drive\dist", "google_drive"),
        ("/home/alice/Google Drive/release", "google_drive"),
        (r"C:\Users\alice\Yandex.Disk\dist", "yandex_disk"),
        (r"C:\Users\alice\Nextcloud\dist", "nextcloud"),
        (r"C:\Users\alice\iCloudDrive\dist", "icloud_drive"),
        (r"C:\Users\alice\iCloud~com~apple~CloudDocs\dist", "icloud_drive"),
        (r"C:\Users\alice\Box\dist", "box"),
        (r"C:\Users\alice\MEGA\dist", "mega"),
        (r"\\server\share\OneDrive\dist", "network"),
        ("//server/share/dist", "network"),
        (r"C:\Users\alice\sandbox\dist", None),
        (r"C:\Users\alice\dist", None),
        ("/tmp/release", None),
        ("", None),
    ],
)
def test_synced_folder_kind_cases(path: str, expected: str | None) -> None:
    assert synced_folder_kind(path) == expected
