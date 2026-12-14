"""Атомарная запись файлов данных: временный файл в той же папке, сброс на диск, замена.

Требование NFR-REL-02.
"""

from __future__ import annotations

import json
import os
import tempfile
import time
from pathlib import Path
from typing import Any

REPLACE_TIMEOUT_SEC = 5.0


def atomic_write_bytes(path: Path, data: bytes) -> None:
    """Пишет файл так, чтобы читатель увидел либо старое, либо новое содержание целиком."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        _replace_with_retry(tmp, path)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


def _replace_with_retry(src: Path, dst: Path) -> None:
    # На Windows замена падает, если файл на мгновение занят читателем или антивирусом.
    deadline = time.monotonic() + REPLACE_TIMEOUT_SEC
    while True:
        try:
            os.replace(src, dst)
            return
        except PermissionError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.05)


def to_json_bytes(document: Any) -> bytes:
    """Сериализует модель Pydantic или словарь в читаемый JSON с завершающим переводом строки."""
    if hasattr(document, "model_dump"):
        document = document.model_dump(mode="json", by_alias=True)
    return (json.dumps(document, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
