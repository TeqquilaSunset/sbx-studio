"""Проверка платформы гипервизора без ``sbx`` (FR-ONB-03, T-2.1.4).

На Windows доступность платформы гипервизора — та же способность
``WHvCapabilityCodeHypervisorPresent`` из ``WinHvPlatform.dll``, которую
проверяет ``sbx diagnose`` (строка ``virtualization``). Библиотеки нет, вызов
не удался или платформа другая — ``None``: состояние неизвестно.
"""

from __future__ import annotations

import ctypes
import sys

#: Значение WHV_CAPABILITY_CODE для HypervisorPresent (whvapi.h).
WHV_CAPABILITY_CODE_HYPERVISOR_PRESENT = 0


def hypervisor_present() -> bool | None:
    """Доступна ли платформа гипервизора: ``True``/``False`` или ``None``."""
    if sys.platform != "win32":
        return None
    return _windows_hypervisor_present()


def _windows_hypervisor_present() -> bool | None:
    """Вызов ``WHvGetCapability(HypervisorPresent)`` через ctypes.

    Возвращает ``bool`` только при успешном HRESULT (0) и заполненном буфере;
    отсутствие DLL, функции или ошибка вызова — ``None``.
    """
    try:
        dll = ctypes.WinDLL("WinHvPlatform.dll")
        get_capability = dll.WHvGetCapability
        get_capability.argtypes = [
            ctypes.c_uint32,
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.POINTER(ctypes.c_uint32),
        ]
        get_capability.restype = ctypes.c_int32
        present = ctypes.c_int32(0)
        written = ctypes.c_uint32(0)
        result = get_capability(
            WHV_CAPABILITY_CODE_HYPERVISOR_PRESENT,
            ctypes.byref(present),
            ctypes.sizeof(present),
            ctypes.byref(written),
        )
    except (OSError, AttributeError, ValueError, ctypes.ArgumentError):
        return None
    if result != 0 or written.value < ctypes.sizeof(present):
        return None
    return bool(present.value)


__all__ = ["WHV_CAPABILITY_CODE_HYPERVISOR_PRESENT", "hypervisor_present"]
