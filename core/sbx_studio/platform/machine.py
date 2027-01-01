"""Возможности машины: число процессоров и объём физической памяти (T-3.14.13).

Нужны `GET /api/v1/system/resources` и предупреждению «поверх возможностей
машины»: рекомендованные ресурсы выпуска и сумма по работающим песочницам
сравниваются с реальными возможностями хоста. Чтение безопасно в демо-режиме:
это только системные сведения ОС, без вызовов `sbx` и Docker.

Память читается ОС-специфично: на Windows — `GlobalMemoryStatusEx`
(`ullTotalPhys`), на POSIX — `sysconf(SC_PAGE_SIZE) * sysconf(SC_PHYS_PAGES)`.
Не удалось прочитать — `None`, а не выдуманное число.
"""

from __future__ import annotations

import ctypes
import os
import sys


def cpu_count() -> int:
    """Число процессоров хоста; неизвестно — 0 (не отрицательное)."""
    count = os.cpu_count()
    return count if count is not None and count > 0 else 0


def posix_memory_bytes(page_size: int, pages: int) -> int | None:
    """Чистый расчёт памяти POSIX: размер страницы на число страниц."""
    if page_size <= 0 or pages <= 0:
        return None
    return page_size * pages


def total_memory_bytes() -> int | None:
    """Полный объём физической памяти хоста в байтах; не удалось — `None`."""
    if sys.platform == "win32":
        return _windows_total_memory_bytes()
    return _posix_total_memory_bytes()


def _windows_total_memory_bytes() -> int | None:
    """`GlobalMemoryStatusEx` через ctypes: поле `ullTotalPhys` — полная память."""
    try:

        class MemoryStatusEx(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_uint32),
                ("dwMemoryLoad", ctypes.c_uint32),
                ("ullTotalPhys", ctypes.c_uint64),
                ("ullAvailPhys", ctypes.c_uint64),
                ("ullTotalPageFile", ctypes.c_uint64),
                ("ullAvailPageFile", ctypes.c_uint64),
                ("ullTotalVirtual", ctypes.c_uint64),
                ("ullAvailVirtual", ctypes.c_uint64),
                ("ullAvailExtendedVirtual", ctypes.c_uint64),
            ]

        status = MemoryStatusEx()
        status.dwLength = ctypes.sizeof(MemoryStatusEx)
        kernel32 = ctypes.windll.kernel32
        if not kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
            return None
        return int(status.ullTotalPhys) or None
    except (AttributeError, OSError, ValueError, ctypes.ArgumentError):
        return None


def _posix_total_memory_bytes() -> int | None:
    """`sysconf(SC_PAGE_SIZE) * sysconf(SC_PHYS_PAGES)`; нет вызова — `None`."""
    sysconf = getattr(os, "sysconf", None)
    if sysconf is None:
        return None
    try:
        page_size = int(sysconf("SC_PAGE_SIZE"))
        pages = int(sysconf("SC_PHYS_PAGES"))
    except (TypeError, ValueError, OSError):
        return None
    return posix_memory_bytes(page_size, pages)


__all__ = [
    "cpu_count",
    "posix_memory_bytes",
    "total_memory_bytes",
]
