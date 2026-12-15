r"""Каталог данных приложения и его раскладка (раздел 5.1 модели данных).

Каталог по умолчанию — `%LOCALAPPDATA%\sbx-studio`; переопределяется аргументом
`--data-dir`. Одинаков для настольной и браузерной оболочек. Каталоги `run/` и
`logs/` доступны только пользователю (10.3.3): пропуск запуска, сведения о
работающем ядре и журнал содержат секреты.
"""

from __future__ import annotations

import ctypes
import logging
import os
import sys
from dataclasses import dataclass
from pathlib import Path

APP_DIR_NAME = "sbx-studio"

# Режим файлов в run/ (пропуск запуска, сведения о ядре, журнал запуска).
RUN_FILE_MODE = 0o600
# Режим каталогов с секретами на POSIX (run/, logs/).
RUN_DIR_MODE = 0o700

_logger = logging.getLogger(__name__)

if sys.platform == "win32":
    # DACL каталога run/ (10.3.3): текущий пользователь, SYSTEM и Администраторы,
    # без наследования от родителя. Значения — из winnt.h; биндинг через ctypes,
    # чтобы не тянуть pywin32 в замороженную сборку.
    _advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    _TOKEN_QUERY = 0x0008
    _TOKEN_USER = 1
    _ERROR_INSUFFICIENT_BUFFER = 122
    _SE_FILE_OBJECT = 1
    _DACL_SECURITY_INFORMATION = 0x00000004
    # Защищённый DACL: наследованные записи родителя удаляются (winnt.h).
    _PROTECTED_DACL_SECURITY_INFORMATION = 0x80000000
    _ACL_REVISION = 2
    # ACE_HEADER (4 байта) + ACCESS_MASK (4 байта) — столько до SID в ACE.
    _ACE_FIXED_SIZE = 8
    _ACL_HEADER_SIZE = 8
    # OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE: файлы в run/ наследуют защиту.
    _ACE_INHERIT_FLAGS = 0x0003
    _GENERIC_ALL = 0x10000000
    _LOCAL_SYSTEM_SID = "S-1-5-18"
    _ADMINISTRATORS_SID = "S-1-5-32-544"

    _kernel32.GetCurrentProcess.argtypes = []
    _kernel32.GetCurrentProcess.restype = ctypes.c_void_p
    _kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
    _kernel32.CloseHandle.restype = ctypes.c_int
    _kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    _kernel32.LocalFree.restype = ctypes.c_void_p

    _advapi32.GetLengthSid.argtypes = [ctypes.c_void_p]
    _advapi32.GetLengthSid.restype = ctypes.c_uint32
    _advapi32.OpenProcessToken.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint32,
        ctypes.POINTER(ctypes.c_void_p),
    ]
    _advapi32.OpenProcessToken.restype = ctypes.c_int
    _advapi32.GetTokenInformation.argtypes = [
        ctypes.c_void_p,
        ctypes.c_int,
        ctypes.c_void_p,
        ctypes.c_uint32,
        ctypes.POINTER(ctypes.c_uint32),
    ]
    _advapi32.GetTokenInformation.restype = ctypes.c_int
    _advapi32.ConvertStringSidToSidW.argtypes = [
        ctypes.c_wchar_p,
        ctypes.POINTER(ctypes.c_void_p),
    ]
    _advapi32.ConvertStringSidToSidW.restype = ctypes.c_int
    _advapi32.InitializeAcl.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32]
    _advapi32.InitializeAcl.restype = ctypes.c_int
    _advapi32.AddAccessAllowedAceEx.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint32,
        ctypes.c_uint8,
        ctypes.c_uint32,
        ctypes.c_void_p,
    ]
    _advapi32.AddAccessAllowedAceEx.restype = ctypes.c_int
    _advapi32.SetNamedSecurityInfoW.argtypes = [
        ctypes.c_wchar_p,
        ctypes.c_uint32,
        ctypes.c_uint32,
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_void_p,
    ]
    _advapi32.SetNamedSecurityInfoW.restype = ctypes.c_uint32

    def _current_user_sid() -> bytes:
        """SID текущего пользователя (TOKEN_USER); сбой — OSError."""
        token = ctypes.c_void_p()
        if not _advapi32.OpenProcessToken(
            _kernel32.GetCurrentProcess(), _TOKEN_QUERY, ctypes.byref(token)
        ):
            raise OSError(ctypes.get_last_error(), "OpenProcessToken failed")
        try:
            size = ctypes.c_uint32(0)
            if not _advapi32.GetTokenInformation(token, _TOKEN_USER, None, 0, ctypes.byref(size)):
                error = ctypes.get_last_error()
                if error != _ERROR_INSUFFICIENT_BUFFER or size.value == 0:
                    raise OSError(error, "GetTokenInformation (size) failed")
            buffer = ctypes.create_string_buffer(size.value)
            if not _advapi32.GetTokenInformation(
                token, _TOKEN_USER, buffer, size.value, ctypes.byref(size)
            ):
                raise OSError(ctypes.get_last_error(), "GetTokenInformation failed")
            token_user = ctypes.cast(buffer, ctypes.POINTER(ctypes.c_void_p))
            sid_pointer = token_user[0]
            if not sid_pointer:
                raise OSError("TOKEN_USER has no SID")
            return ctypes.string_at(sid_pointer, _advapi32.GetLengthSid(sid_pointer))
        finally:
            _kernel32.CloseHandle(token)

    def _sid_from_string(text: str) -> bytes:
        """Байты SID по строковой форме (например, `S-1-5-18`)."""
        pointer = ctypes.c_void_p()
        if not _advapi32.ConvertStringSidToSidW(text, ctypes.byref(pointer)):
            raise OSError(ctypes.get_last_error(), f"ConvertStringSidToSidW failed for {text}")
        try:
            return ctypes.string_at(pointer, _advapi32.GetLengthSid(pointer))
        finally:
            _kernel32.LocalFree(pointer)

    def _protected_dacl(sids: list[bytes]) -> ctypes.Array[ctypes.c_char]:
        """DACL «только свои»: по одному ACE GENERIC_ALL с наследованием детям."""
        ace_sizes = [_ACE_FIXED_SIZE + len(sid) for sid in sids]
        acl_size = _ACL_HEADER_SIZE + sum(ace_sizes)
        buffer = ctypes.create_string_buffer(acl_size)
        if not _advapi32.InitializeAcl(buffer, acl_size, _ACL_REVISION):
            raise OSError(ctypes.get_last_error(), "InitializeAcl failed")
        for sid in sids:
            if not _advapi32.AddAccessAllowedAceEx(
                ctypes.cast(buffer, ctypes.c_void_p),
                _ACL_REVISION,
                _ACE_INHERIT_FLAGS,
                _GENERIC_ALL,
                ctypes.cast(ctypes.c_char_p(sid), ctypes.c_void_p),
            ):
                raise OSError(ctypes.get_last_error(), "AddAccessAllowedAceEx failed")
        return buffer

    def _apply_protected_dacl(path: Path, dacl: ctypes.Array[ctypes.c_char]) -> None:
        """Ставит защищённый DACL: наследованные записи родителя удаляются."""
        status = _advapi32.SetNamedSecurityInfoW(
            str(path),
            _SE_FILE_OBJECT,
            _DACL_SECURITY_INFORMATION | _PROTECTED_DACL_SECURITY_INFORMATION,
            None,
            None,
            ctypes.cast(dacl, ctypes.c_void_p),
            None,
        )
        if status != 0:
            raise OSError(status, f"SetNamedSecurityInfoW failed for {path}")

    def _restrict_windows(run_dir: Path) -> None:
        """Защищает `run/` и уже лежащие в нём файлы (10.3.3)."""
        dacl = _protected_dacl(
            [
                _current_user_sid(),
                _sid_from_string(_LOCAL_SYSTEM_SID),
                _sid_from_string(_ADMINISTRATORS_SID),
            ]
        )
        _apply_protected_dacl(run_dir, dacl)
        for child in run_dir.iterdir():
            if child.is_file():
                _apply_protected_dacl(child, dacl)


def _restrict_posix(run_dir: Path, logs_dir: Path) -> None:  # pragma: win32-no-cover
    """Ограничивает права chmod-ом: каталоги 0700, файлы run/ 0600."""
    for directory in (run_dir, logs_dir):
        os.chmod(directory, RUN_DIR_MODE)
    for child in run_dir.iterdir():
        if child.is_file():
            os.chmod(child, RUN_FILE_MODE)


def _restrict_permissions(run_dir: Path, logs_dir: Path) -> None:
    """Ограничивает доступ к каталогам с секретами; сбой — предупреждение (10.3.3).

    Работа продолжается: ограничение прав не должно мешать запуску ядра.
    """
    try:
        if sys.platform == "win32":
            _restrict_windows(run_dir)
        else:
            _restrict_posix(run_dir, logs_dir)  # pragma: win32-no-cover
    except OSError as error:
        _logger.warning("could not restrict permissions of %s: %s", run_dir, error)


def default_data_dir() -> Path:
    """Каталог данных по умолчанию: `%LOCALAPPDATA%\\sbx-studio`."""
    base = os.environ.get("LOCALAPPDATA")
    if base:
        return Path(base) / APP_DIR_NAME
    # Windows-переменной нет (другие платформы) — обычное место пользовательских данных.
    return Path.home() / ".local" / "share" / APP_DIR_NAME


@dataclass(frozen=True)
class AppPaths:
    """Места файлов внутри каталога данных; создаётся функцией `for_data_dir`."""

    root: Path

    @classmethod
    def for_data_dir(cls, data_dir: Path) -> AppPaths:
        return cls(data_dir)

    @property
    def run_dir(self) -> Path:
        return self.root / "run"

    @property
    def logs_dir(self) -> Path:
        return self.root / "logs"

    @property
    def operations_logs_dir(self) -> Path:
        return self.logs_dir / "operations"

    @property
    def history_dir(self) -> Path:
        return self.root / "history"

    @property
    def settings_file(self) -> Path:
        return self.root / "settings.json"

    @property
    def instance_file(self) -> Path:
        """Сведения о работающем ядре: идентификатор процесса, порт, время."""
        return self.run_dir / "instance.json"

    @property
    def bootstrap_file(self) -> Path:
        """Пропуск запуска в браузерном режиме (раздел 10.3.3)."""
        return self.run_dir / "bootstrap.token"

    @property
    def app_log_file(self) -> Path:
        return self.logs_dir / "app.log"

    def ensure(self) -> None:
        """Создаёт каталоги данных, если их ещё нет, и ограничивает права (10.3.3).

        `run/` и `logs/` с пропусками и журналом должны быть доступны только
        пользователю; на Windows `run/` получает защищённый DACL без
        наследования от родительского каталога. Ограничение затрагивает и
        уже существующие файлы `run/` (журнал запуска, блокировки). Неудача
        не останавливает работу — предупреждение в журнал.
        """
        for directory in (
            self.root,
            self.run_dir,
            self.logs_dir,
            self.operations_logs_dir,
            self.history_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)
        _restrict_permissions(self.run_dir, self.logs_dir)
