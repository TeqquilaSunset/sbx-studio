r"""Каталог данных приложения и его раскладка (раздел 5.1 модели данных).

Каталог по умолчанию — `%LOCALAPPDATA%\sbx-studio`; переопределяется аргументом
`--data-dir`. Одинаков для настольной и браузерной оболочек.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

APP_DIR_NAME = "sbx-studio"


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
        """Создаёт каталоги данных, если их ещё нет."""
        for directory in (
            self.root,
            self.run_dir,
            self.logs_dir,
            self.operations_logs_dir,
            self.history_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)
