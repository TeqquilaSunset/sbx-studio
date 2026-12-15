"""Внешние изменения файлов библиотеки: время, размер, хеш, таймер (10.7.5, FR-LIB-06).

Проверка — по таймеру каждые 2 секунды и перед каждым чтением; изменённый файл
перечитывается, служба испускает событие `library.changed`. Публикацию в шину
делает тот, кто подключает `LibraryService`. Изменение должно обнаруживаться
не позднее 3 секунд.
"""

from __future__ import annotations

import hashlib
import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from pydantic import Field, JsonValue

from sbx_studio.shared.models import CamelModel

_logger = logging.getLogger(__name__)

POLL_INTERVAL_SEC = 2.0

# Каталоги с файлами, за которыми следим (манифест — отдельно, из корня).
TRACKED_DIRECTORIES: tuple[str, ...] = ("groups", "providers", "images", "stores", "certs")


class LibraryChange(CamelModel):
    """Событие `library.changed`; `data` — новые хеши изменившихся файлов."""

    kind: Literal["library.changed"] = "library.changed"
    library: str
    files: list[str]
    data: dict[str, JsonValue] = Field(default_factory=dict)


@dataclass(frozen=True)
class FileChange:
    """Одно изменение: путь относительно корня и новый хеш (None — файл удалён)."""

    path: str
    hash: str | None


def content_hash(data: bytes) -> str:
    """Хеш содержания файла — sha256 в hex."""
    return hashlib.sha256(data).hexdigest()


@dataclass
class _Tracked:
    mtime_ns: int
    size: int
    hash: str | None


class LibraryWatcher:
    """Следит за файлами одной библиотеки; `poll` проверяет, `start` гоняет таймер."""

    def __init__(
        self,
        root: Path,
        *,
        interval: float = POLL_INTERVAL_SEC,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._root = root
        self._interval = interval
        self._sleep = sleep
        self._state: dict[str, _Tracked] = {}
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._callback: Callable[[list[FileChange]], None] | None = None
        self._initialized = False

    @property
    def interval(self) -> float:
        return self._interval

    def tracked_files(self) -> list[Path]:
        """Манифест и все файлы YAML/Pem в отслеживаемых каталогах."""
        files = [self._root / "library.yaml"]
        for directory in TRACKED_DIRECTORIES:
            folder = self._root / directory
            if not folder.is_dir():
                continue
            files.extend(sorted(folder.glob("*.yaml")))
            if directory == "certs":
                files.extend(sorted(folder.glob("*.pem")))
        return [path for path in files if path.exists()]

    def poll(self) -> list[FileChange]:
        """Проверяет все файлы; возвращает изменения и обновляет запомненное состояние.

        Первый вызов — снимок состояния: изменений он не сообщает.
        """
        changes: list[FileChange] = []
        with self._lock:
            first_time = not self._initialized
            self._initialized = True
            seen: set[str] = set()
            for path in self.tracked_files():
                relative = path.relative_to(self._root).as_posix()
                seen.add(relative)
                try:
                    stat = path.stat()
                except OSError:
                    continue
                marker = (stat.st_mtime_ns, stat.st_size)
                known = self._state.get(relative)
                if known is not None and (known.mtime_ns, known.size) == marker:
                    continue
                try:
                    digest = content_hash(path.read_bytes())
                except OSError:
                    continue
                if known is None or known.hash != digest:
                    changes.append(FileChange(relative, digest))
                self._state[relative] = _Tracked(stat.st_mtime_ns, stat.st_size, digest)
            for relative in self._state:
                if relative not in seen:
                    changes.append(FileChange(relative, None))
            for change in changes:
                if change.hash is None:
                    self._state.pop(change.path, None)
            return [] if first_time else changes

    def snapshot(self) -> None:
        """Запоминает текущее состояние без сообщений об изменениях."""
        self.poll()

    def start(self, callback: Callable[[list[FileChange]], None]) -> None:
        """Запускает таймер; callback вызывается из отдельного потока."""
        if self._thread is not None:
            return
        self._callback = callback
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._loop, name="library-watcher", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """Останавливает таймер и ждёт завершения потока."""
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None

    def run_once(self, callback: Callable[[list[FileChange]], None]) -> None:
        """Один шаг цикла: проверка и уведомление; вызывается и таймером, и тестами."""
        changes = self.poll()
        if changes:
            callback(changes)

    def _loop(self) -> None:
        callback = self._callback
        while callback is not None and not self._stop_event.is_set():
            self._sleep(self._interval)
            if self._stop_event.is_set():
                break
            try:
                self.run_once(callback)
            except Exception:  # сбой шага не убивает поток наблюдателя
                _logger.exception("library watcher step failed")
