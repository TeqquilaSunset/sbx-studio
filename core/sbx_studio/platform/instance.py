"""Одиночный экземпляр ядра: именованный мьютекс на Windows, блокировка файла на других.

Раздел 10.3.2, FR-APP-04: второй экземпляр с тем же каталогом данных завершается
с кодом «уже запущено». Имя мьютекса привязано к каталогу данных, чтобы тесты
и разные каталоги данных не мешали друг другу.
"""

from __future__ import annotations

import ctypes
import hashlib
import os
import sys
from pathlib import Path

if sys.platform == "win32":
    _INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value
    _ERROR_ALREADY_EXISTS = 183
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
    _kernel32.CreateMutexW.restype = ctypes.c_void_p
    _kernel32.ReleaseMutex.argtypes = [ctypes.c_void_p]
    _kernel32.CloseHandle.argtypes = [ctypes.c_void_p]


class InstanceLock:
    """Захват одиночного экземпляра; `acquire` возвращает `False`, если он уже занят."""

    def __init__(self, data_dir: Path) -> None:
        self._data_dir = data_dir
        self._handle: int | None = None
        self._lock_file: int | None = None

    def acquire(self) -> bool:
        """Захватывает мьютекс; `False` — экземпляр с этим каталогом уже работает."""
        if sys.platform == "win32":
            return self._acquire_mutex()
        return self._acquire_file_lock()

    def release(self) -> None:
        """Освобождает захват; безопасно вызывать даже без захвата."""
        if sys.platform == "win32":
            if self._handle is not None:
                _kernel32.ReleaseMutex(self._handle)
                _kernel32.CloseHandle(self._handle)
                self._handle = None
        else:  # pragma: win32-no-cover
            if self._lock_file is not None:
                import fcntl

                fcntl.flock(self._lock_file, fcntl.LOCK_UN)
                os.close(self._lock_file)
                self._lock_file = None

    def __enter__(self) -> InstanceLock:
        if not self.acquire():
            raise RuntimeError("instance lock is held by another process")
        return self

    def __exit__(self, *_args: object) -> None:
        self.release()

    def _mutex_name(self) -> str:
        # Namespace "Local" — внутри сеанса пользователя; привязка к каталогу данных.
        digest = hashlib.sha256(os.fspath(self._data_dir).encode("utf-8")).hexdigest()[:16]
        return f"Local\\sbx-studio-{digest}"

    def _acquire_mutex(self) -> bool:
        handle = _kernel32.CreateMutexW(None, False, self._mutex_name())
        if handle is None or handle == _INVALID_HANDLE_VALUE:  # pragma: win32-no-cover
            return False
        if ctypes.get_last_error() == _ERROR_ALREADY_EXISTS:
            _kernel32.CloseHandle(handle)
            return False
        self._handle = int(handle)
        return True

    def _acquire_file_lock(self) -> bool:
        if sys.platform == "win32":  # pragma: win32-no-cover
            # acquire() на Windows уходит в мьютекс; сюда не доходит.
            return False
        import fcntl

        self._data_dir.mkdir(parents=True, exist_ok=True)
        path = self._data_dir / "instance.lock"
        fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(fd)
            return False
        self._lock_file = fd
        return True
