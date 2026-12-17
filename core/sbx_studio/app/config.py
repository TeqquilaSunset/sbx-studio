"""Конфигурация службы: аргументы запуска, их проверка, источник пропуска запуска.

Раздел 10.3.2: адрес, отличный от `127.0.0.1`, отклоняется до всего остального
(код выхода 2, NFR-SEC-01).
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

LOOPBACK_HOST = "127.0.0.1"
BOOTSTRAP_ENV = "SBX_STUDIO_BOOTSTRAP"
# Исполняемый файл оболочки и его аргументы — для ярлыков профилей (FR-PRF-09).
DESKTOP_EXE_ENV = "SBX_STUDIO_DESKTOP_EXE"
DESKTOP_ARGS_ENV = "SBX_STUDIO_DESKTOP_ARGS"

# Код выхода при непригодных аргументах; «уже запущено» — в app/lifecycle.py.
EXIT_USAGE = 2


class ConfigError(Exception):
    """Непригодная конфигурация запуска; сообщение — английский технический текст."""


def bootstrap_source() -> str:
    """Откуда берётся пропуск запуска: переменная окружения или файл `run/`."""
    return "env" if os.environ.get(BOOTSTRAP_ENV) else "file"


def desktop_executable() -> str | None:
    """Исполняемый файл оболочки из окружения; пусто — его нет (`None`)."""
    value = os.environ.get(DESKTOP_EXE_ENV, "").strip()
    return value or None


def desktop_args() -> list[str]:
    """Аргументы запуска оболочки из JSON-списка строк; битый — пустой список."""
    raw = os.environ.get(DESKTOP_ARGS_ENV, "").strip()
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except ValueError:
        return []
    if not isinstance(parsed, list) or not all(isinstance(item, str) for item in parsed):
        return []
    return list(parsed)


def _valid_dev_origin(value: str) -> bool:
    # Источник разработки — полный URL, чтобы сравнивать с заголовком Origin.
    from urllib.parse import urlsplit

    parts = urlsplit(value)
    return parts.scheme in ("http", "https") and bool(parts.netloc)


class AppConfig:
    """Проверенная конфигурация одного запуска ядра; создаётся только через `create`."""

    def __init__(
        self,
        *,
        host: str,
        port: int,
        data_dir: Path,
        demo: bool,
        dev_origin: str | None,
        parent_pid: int | None,
        bootstrap_source_value: str,
        desktop_executable_value: str | None = None,
        desktop_args_value: list[str] | None = None,
    ) -> None:
        self.host = host
        self.port = port
        self.data_dir = data_dir
        self.demo = demo
        self.dev_origin = dev_origin
        self.parent_pid = parent_pid
        self.bootstrap_source = bootstrap_source_value
        self.desktop_executable = desktop_executable_value
        self.desktop_args = list(desktop_args_value or [])

    @classmethod
    def create(
        cls,
        *,
        host: str = LOOPBACK_HOST,
        port: int = 0,
        data_dir: Path | None = None,
        demo: bool = False,
        dev_origin: str | None = None,
        parent_pid: int | None = None,
    ) -> AppConfig:
        """Проверяет аргументы и собирает конфигурацию; ошибка — `ConfigError`.

        Проверка адреса идёт первой: неправильный адрес отклоняется до создания
        каталогов и захвата одиночного экземпляра (NFR-SEC-01).
        """
        if host != LOOPBACK_HOST:
            raise ConfigError(f"host must be {LOOPBACK_HOST}, got {host!r}")
        if not 0 <= port <= 65535:
            raise ConfigError(f"port must be 0..65535, got {port}")
        if parent_pid is not None and parent_pid <= 0:
            raise ConfigError(f"parent-pid must be a positive number, got {parent_pid}")
        if dev_origin is not None:
            # В замороженной сборке флаг недоступен (раздел 10.3.5).
            if getattr(sys, "frozen", False):
                raise ConfigError("--dev-origin is not available in a frozen build")
            if not _valid_dev_origin(dev_origin):
                raise ConfigError(f"dev-origin must be an http(s) URL, got {dev_origin!r}")
        return cls(
            host=host,
            port=port,
            data_dir=data_dir if data_dir is not None else _default_data_dir(),
            demo=demo,
            dev_origin=dev_origin,
            parent_pid=parent_pid,
            bootstrap_source_value=bootstrap_source(),
            desktop_executable_value=desktop_executable(),
            desktop_args_value=desktop_args(),
        )


def _default_data_dir() -> Path:
    # Отдельная функция, чтобы paths.py импортировался лениво при ошибке адреса.
    from sbx_studio.app.paths import default_data_dir

    return default_data_dir()
