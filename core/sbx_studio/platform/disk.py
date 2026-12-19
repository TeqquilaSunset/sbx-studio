"""Свободное место на диске и пробная запись для каталогов приложения и сборок (FR-DIA-01)."""

from __future__ import annotations

import os
import shutil
import time
from dataclasses import dataclass
from pathlib import Path

from sbx_studio.platform.paths import long_path
from sbx_studio.shared.problems import CodeError, ErrorBody


def _existing_target(path: str) -> str:
    """Путь или ближайший существующий родитель: несуществующий каталог не мешает."""
    candidate = path
    while not os.path.exists(candidate):
        parent = os.path.dirname(candidate)
        if parent == candidate or not parent:
            break
        candidate = parent
    return candidate


def free_space(path: Path) -> int:
    """Свободные байты на диске, где лежит ``path``; отсутствующий диск — `disk.unavailable`."""
    absolute = os.path.abspath(os.fspath(path))
    target = _existing_target(long_path(absolute))
    try:
        return int(shutil.disk_usage(target).free)
    except OSError as error:
        raise CodeError(
            ErrorBody(
                code="disk.unavailable",
                params={"reason": type(error).__name__},
                technical=f"disk usage failed for target: {type(error).__name__}",
            )
        ) from None


def volume_space(path: Path) -> tuple[int, int]:
    """Свободные и полные байты тома, где лежит ``path``; сбой — `disk.unavailable`."""
    absolute = os.path.abspath(os.fspath(path))
    target = _existing_target(long_path(absolute))
    try:
        usage = shutil.disk_usage(target)
    except OSError as error:
        raise CodeError(
            ErrorBody(
                code="disk.unavailable",
                params={"reason": type(error).__name__},
                technical=f"disk usage failed for target: {type(error).__name__}",
            )
        ) from None
    return int(usage.free), int(usage.total)


# --- пробная запись для замера скорости (FR-DIA-04, T-3.6.3) -------------------

#: Размер блока пробной записи: 1 МиБ — типичный объём буфера записи.
PROBE_BLOCK_BYTES = 1024 * 1024
#: Предел пробы по объёму: 64 МиБ хватает для устойчивого замера на SSD и HDD.
PROBE_MAX_BYTES = 64 * PROBE_BLOCK_BYTES
#: Предел пробы по времени: три секунды — замер не должен задерживать запрос.
PROBE_MAX_SECONDS = 3.0
#: Имя файла пробы в каталоге состояния ``sbx``.
PROBE_FILE_NAME = "sbx-studio-speed-probe.tmp"


@dataclass(frozen=True)
class SpeedProbe:
    """Итог пробной записи: сколько байтов записано и за какое время (с ``fsync``)."""

    bytes_written: int
    elapsed_sec: float


def write_speed_probe(
    directory: Path,
    *,
    block_bytes: int = PROBE_BLOCK_BYTES,
    max_bytes: int = PROBE_MAX_BYTES,
    max_seconds: float = PROBE_MAX_SECONDS,
    file_name: str = PROBE_FILE_NAME,
) -> SpeedProbe:
    """Пробная запись в ``directory``: блоками до предела по объёму или времени.

    Замер — время всей записи вместе с ``flush``/``fsync`` (иначе кеш ОС
    приукрашивает скорость). Файл удаляется всегда — даже после сбоя записи;
    ошибка записи или удаления поднимается вызывающей стороне как ``OSError``.
    """
    path = Path(long_path(directory / file_name))
    block = b"\x00" * block_bytes
    written = 0
    started = time.monotonic()
    try:
        with open(path, "wb") as handle:
            while written < max_bytes:
                handle.write(block)
                written += block_bytes
                if time.monotonic() - started >= max_seconds:
                    break
            handle.flush()
            os.fsync(handle.fileno())
        elapsed = time.monotonic() - started
    finally:
        path.unlink()
    return SpeedProbe(bytes_written=written, elapsed_sec=elapsed)


__all__ = [
    "PROBE_BLOCK_BYTES",
    "PROBE_FILE_NAME",
    "PROBE_MAX_BYTES",
    "PROBE_MAX_SECONDS",
    "SpeedProbe",
    "free_space",
    "volume_space",
    "write_speed_probe",
]
