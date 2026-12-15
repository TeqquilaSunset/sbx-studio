"""Каталог данных и раскладка (T-1.2.1, раздел 5.1); права на секретные каталоги."""

from __future__ import annotations

import ctypes
import stat
import sys
from pathlib import Path

import pytest

from sbx_studio.app import paths as paths_module
from sbx_studio.app.paths import AppPaths, default_data_dir


def test_default_data_dir_uses_local_appdata(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOCALAPPDATA", r"C:\Users\demo\AppData\Local")
    assert default_data_dir() == Path(r"C:\Users\demo\AppData\Local\sbx-studio")


def test_default_data_dir_falls_back_without_local_appdata(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LOCALAPPDATA", raising=False)
    fallback = default_data_dir()
    assert fallback.name == "sbx-studio"
    assert ".local" in str(fallback)


def test_layout_creates_required_subdirs(tmp_path: Path) -> None:
    paths = AppPaths.for_data_dir(tmp_path / "data")
    paths.ensure()

    assert (tmp_path / "data" / "run").is_dir()
    assert (tmp_path / "data" / "logs").is_dir()
    assert (tmp_path / "data" / "logs" / "operations").is_dir()
    assert (tmp_path / "data" / "history").is_dir()


def test_file_locations(tmp_path: Path) -> None:
    paths = AppPaths.for_data_dir(tmp_path)

    assert paths.settings_file == tmp_path / "settings.json"
    assert paths.instance_file == tmp_path / "run" / "instance.json"
    assert paths.bootstrap_file == tmp_path / "run" / "bootstrap.token"
    assert paths.app_log_file == tmp_path / "logs" / "app.log"
    assert paths.operations_logs_dir == tmp_path / "logs" / "operations"
    assert paths.history_dir == tmp_path / "history"


def test_ensure_is_idempotent(tmp_path: Path) -> None:
    paths = AppPaths.for_data_dir(tmp_path)
    paths.ensure()
    paths.ensure()  # повторный вызов не падает
    assert (tmp_path / "logs" / "operations").is_dir()


# --- права доступа к каталогам с секретами (10.3.3, дефект из ревью) ---


def test_ensure_restricts_run_and_logs_on_posix(tmp_path: Path) -> None:
    """POSIX: run/ и logs/ — 0700, файлы run/ — 0600, включая существующие."""
    if sys.platform == "win32":
        pytest.skip("chmod-проверка только на POSIX")
    paths = AppPaths.for_data_dir(tmp_path / "data")
    paths.ensure()
    # Файл, созданный до ограничения (как core.log у пусковой команды).
    (paths.run_dir / "bootstrap.token").write_text("t", encoding="ascii")
    paths.ensure()

    assert stat.S_IMODE(paths.run_dir.stat().st_mode) == 0o700
    assert stat.S_IMODE(paths.logs_dir.stat().st_mode) == 0o700
    assert stat.S_IMODE((paths.run_dir / "bootstrap.token").stat().st_mode) == 0o600


def _read_dacl_aces(path: Path) -> list[tuple[str, int]]:
    """ACE каталога/файла: [(sid-строка, флаги)]; доступ через GetNamedSecurityInfoW."""
    advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    owner = ctypes.c_void_p()
    group = ctypes.c_void_p()
    dacl = ctypes.c_void_p()
    descriptor = ctypes.c_void_p()
    status = advapi32.GetNamedSecurityInfoW(
        str(path),
        1,  # SE_FILE_OBJECT
        4,  # DACL_SECURITY_INFORMATION
        ctypes.byref(owner),
        ctypes.byref(group),
        ctypes.byref(dacl),
        None,
        ctypes.byref(descriptor),
    )
    assert status == 0, f"GetNamedSecurityInfoW failed with {status}"
    assert dacl.value is not None
    try:
        header = ctypes.string_at(dacl, 8)
        ace_count = int.from_bytes(header[4:6], "little")
        offset = 8
        aces: list[tuple[str, int]] = []
        for _ in range(ace_count):
            ace_header = ctypes.string_at(dacl.value + offset, 8)
            ace_type = ace_header[0]
            ace_flags = ace_header[1]
            ace_size = int.from_bytes(ace_header[2:4], "little")
            if ace_type == 0:  # ACCESS_ALLOWED_ACE: SID начинается с 8-го байта
                sid_pointer = ctypes.c_void_p(dacl.value + offset + 8)
                text = ctypes.c_wchar_p()
                assert advapi32.ConvertSidToStringSidW(sid_pointer, ctypes.byref(text))
                assert text.value is not None
                aces.append((text.value, ace_flags))
                kernel32.LocalFree(ctypes.cast(text, ctypes.c_void_p))
            offset += ace_size
        return aces
    finally:
        kernel32.LocalFree(descriptor)


def test_ensure_protects_run_dir_dacl_on_windows(tmp_path: Path) -> None:
    """Windows: run/ — защищённый DACL без наследования от родителя (10.3.3).

    Дефект из ревью: права наследовались от каталога данных, и при
    `--data-dir` в общем месте пропуск читал любой локальный пользователь.
    """
    if sys.platform != "win32":
        pytest.skip("DACL-проверка только на Windows")
    paths = AppPaths.for_data_dir(tmp_path / "data")
    paths.ensure()
    # Файл, созданный уже после защиты: наследует ACE каталога.
    paths.bootstrap_file.write_text("t", encoding="ascii")

    user_sid = ctypes.c_wchar_p()
    advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
    sid_bytes = paths_module._current_user_sid()
    assert advapi32.ConvertSidToStringSidW(
        ctypes.cast(ctypes.c_char_p(sid_bytes), ctypes.c_void_p), ctypes.byref(user_sid)
    )
    expected = {"S-1-5-18", "S-1-5-32-544", user_sid.value}

    # Каталог run/: только явные записи «свои + SYSTEM + Администраторы».
    run_aces = _read_dacl_aces(paths.run_dir)
    assert {sid for sid, _flags in run_aces} == expected, f"unexpected ACEs: {run_aces}"
    for _sid, flags in run_aces:
        # INHERITED_ACE (0x10): записей, унаследованных от родителя, быть не должно.
        assert not flags & 0x10

    # Файл внутри run/ наследует те же записи от защищённого каталога —
    # поэтому пропуск запуска недоступен посторонним (INHERITED_ACE у файла —
    # норма: это признак наследования от защищённого родителя, не от чужого).
    file_aces = _read_dacl_aces(paths.bootstrap_file)
    assert {sid for sid, _flags in file_aces} == expected


def test_ensure_restricted_files_keep_working_after_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Неудача ограничения прав не мешает работе: предупреждение, каталоги на месте."""
    paths = AppPaths.for_data_dir(tmp_path / "data")

    def broken_set_dacl(_path: Path, _dacl: object) -> None:
        raise OSError(5, "access denied")

    if sys.platform == "win32":
        monkeypatch.setattr(paths_module, "_apply_protected_dacl", broken_set_dacl)
    else:

        def broken_chmod(_path: Path, _mode: int) -> None:
            raise OSError(1, "operation not permitted")

        monkeypatch.setattr(paths_module.os, "chmod", broken_chmod)
    paths.ensure()  # не должно поднимать исключение

    assert paths.run_dir.is_dir()
    assert paths.logs_dir.is_dir()
