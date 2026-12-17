"""Журнал приложения: `logs/app.log` с ротацией и сокрытием секретов (NFR-OBS-01).

Ротация: 10 файлов по 5 МБ (сама `app.log` плюс девять `app.log.N`). Каждая запись
проходит фильтр сокрытия `SecretScrubber`; исходящих запросов приложение не делает
(NFR-SEC-11).
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from logging.handlers import RotatingFileHandler
from pathlib import Path

from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

LOG_MAX_BYTES = 5 * 1024 * 1024
# app.log + 9 ролловеров = 10 файлов по 5 МБ.
LOG_BACKUP_COUNT = 9

_FORMAT = "%(asctime)s %(levelname)s %(name)s %(message)s"

_LOG_LEVELS = {
    "debug": logging.DEBUG,
    "info": logging.INFO,
    "warning": logging.WARNING,
    "error": logging.ERROR,
}

# Отдельный форматировщик только для трассировок: секреты в них прячутся здесь,
# а не при выводе (NFR-SEC-07).
_TRACE_FORMATTER = logging.Formatter()

# Текущий обработчик файла, чтобы повторная настройка не задваивала записи.
_installed: RotatingFileHandler | None = None


class ScrubbingFilter(logging.Filter):
    """Фильтр сокрытия: заменяет зарегистрированные значения и похожее на ключ."""

    def __init__(self, scrubber: SecretScrubber) -> None:
        super().__init__()
        self._scrubber = scrubber

    def filter(self, record: logging.LogRecord) -> bool:
        message = record.getMessage()
        record.msg = self._scrubber.hide(message)
        record.args = None
        # Трассировка форматируется позже, мимо этого фильтра, поэтому прячем
        # секреты в готовом тексте и запоминаем его в exc_text (NFR-SEC-07).
        if record.exc_info is not None:
            record.exc_text = self._scrubber.hide(_TRACE_FORMATTER.formatException(record.exc_info))
            record.exc_info = None
        if record.stack_info:
            record.stack_info = self._scrubber.hide(record.stack_info)
        return True


def log_level(settings: SettingsStore) -> int:
    """Уровень корневого журнала по настройкам ядра (FR-APP-05)."""
    return _LOG_LEVELS.get(settings.data.logging.level, logging.INFO)


def cleanup_rotated(log_file: Path, retention_days: int, *, now: datetime | None = None) -> int:
    """Удаляет ротированные файлы `app.log.N` старше срока хранения (FR-APP-05).

    Сам `app.log` не трогается: активный файл ротирует обработчик. Возвращает
    число удалённых файлов; нечитаемый или занятый файл пропускается.
    """
    moment = now if now is not None else datetime.now(UTC)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    cutoff = moment - timedelta(days=retention_days)
    folder = log_file.parent
    if not folder.is_dir():
        return 0
    prefix = f"{log_file.name}."
    removed = 0
    for path in folder.iterdir():
        if not path.name.startswith(prefix):
            continue
        if not path.name[len(prefix) :].isdigit() or not path.is_file():
            continue
        try:
            if datetime.fromtimestamp(path.stat().st_mtime, tz=UTC) >= cutoff:
                continue
            path.unlink()
            removed += 1
        except OSError:
            continue
    return removed


def setup_app_logging(
    log_file: Path,
    scrubber: SecretScrubber,
    *,
    level: int = logging.INFO,
    max_bytes: int = LOG_MAX_BYTES,
    backup_count: int = LOG_BACKUP_COUNT,
) -> None:
    """Направляет журнал ядра в файл с ротацией; стандартный вывод остаётся чистым.

    Стандартный вывод используется только строкой готовности (10.3.2), поэтому
    обработчики консоли не ставятся вовсе.
    """
    global _installed
    log_file.parent.mkdir(parents=True, exist_ok=True)
    root = logging.getLogger()
    root.setLevel(level)
    if _installed is not None:
        root.removeHandler(_installed)
        _installed.close()
    handler = RotatingFileHandler(
        log_file, maxBytes=max_bytes, backupCount=backup_count, encoding="utf-8"
    )
    handler.setFormatter(logging.Formatter(_FORMAT))
    handler.addFilter(ScrubbingFilter(scrubber))
    root.addHandler(handler)
    _installed = handler
