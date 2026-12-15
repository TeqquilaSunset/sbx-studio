"""Свободное место на диске для каталогов приложения и сборок (FR-DIA-01)."""

from __future__ import annotations

import os
import shutil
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


__all__ = ["free_space"]
