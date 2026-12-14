"""Настройки приложения: `settings.json` с версией схемы и атомарной записью.

Раздел 5.4 модели данных; требование FR-APP-02.
"""

from __future__ import annotations

import contextlib
import logging
import threading
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Literal

from pydantic import ConfigDict, Field, JsonValue

from sbx_studio.shared.models import CamelModel
from sbx_studio.store.atomic import atomic_write_bytes, to_json_bytes

_logger = logging.getLogger(__name__)

LIBRARY_ID_PATTERN = r"^lib-[0-9a-f]{8}$"


class LibraryRef(CamelModel):
    """Библиотека образов в списке настроек; `id` неизменяем, `path` — машинный путь."""

    id: str = Field(pattern=LIBRARY_ID_PATTERN)
    name: str = Field(min_length=1, max_length=80)
    path: str = Field(min_length=1)


class LoggingSettings(CamelModel):
    level: Literal["debug", "info", "warning", "error"] = "info"
    retention_days: int = Field(default=14, ge=1, le=365)


class Settings(CamelModel):
    """Содержимое `settings.json`; поля этапа 2 добавляются по мере появления экранов."""

    # Неизвестные поля не считают файл испорченным: их пишет более новая версия приложения.
    model_config = ConfigDict(extra="ignore")

    version: Literal[1] = 1
    language: Literal["auto", "ru", "en"] = "auto"
    theme: Literal["system", "light", "dark"] = "system"
    accent: Literal["blue", "teal", "plum", "graphite"] = "blue"
    libraries: list[LibraryRef] = Field(default_factory=list)
    current_library: str | None = None
    workspaces_root: str | None = None
    server_port: int = Field(default=0, ge=0, le=65535)
    logging: LoggingSettings = LoggingSettings()
    advanced_mode: bool = False
    demo: bool = False
    onboarding: dict[str, JsonValue] = Field(default_factory=dict)


def new_library_id() -> str:
    return "lib-" + uuid.uuid4().hex[:8]


class SettingsStore:
    """Читает и пишет настройки; чтение-изменение-запись атомарны между потоками."""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.RLock()
        self._data = self._read()

    @property
    def path(self) -> Path:
        return self._path

    @property
    def data(self) -> Settings:
        """Текущие настройки; изменять их можно только через `update` или `replace`."""
        with self._lock:
            return self._data.model_copy(deep=True)

    def update(self, mutate: Callable[[Settings], None]) -> Settings:
        """Меняет копию, проверяет и записывает; при ошибке проверки файл остаётся прежним."""
        with self._lock:
            draft = self._data.model_copy(deep=True)
            mutate(draft)
            return self._save(draft)

    def replace(self, settings: Settings) -> Settings:
        with self._lock:
            return self._save(settings)

    def _read(self) -> Settings:
        if not self._path.exists():
            return Settings()
        try:
            raw = self._path.read_bytes()
            data = Settings.model_validate_json(raw)
        except (OSError, ValueError) as error:
            broken = self._path.with_name(f"{self._path.name}.corrupt-{uuid.uuid4().hex[:8]}")
            with contextlib.suppress(OSError):
                self._path.replace(broken)
            _logger.warning(
                "settings unreadable, defaults used: %s: %s", type(error).__name__, error
            )
            return Settings()
        return self._normalize(data)

    def _save(self, data: Settings) -> Settings:
        data = self._normalize(data)
        atomic_write_bytes(self._path, to_json_bytes(data))
        self._data = data
        return data.model_copy(deep=True)

    @staticmethod
    def _normalize(data: Settings) -> Settings:
        # Текущая библиотека всегда одна из списка; после удаления — первая или никакая.
        ids = [item.id for item in data.libraries]
        if data.current_library not in ids:
            data.current_library = ids[0] if ids else None
        return data
