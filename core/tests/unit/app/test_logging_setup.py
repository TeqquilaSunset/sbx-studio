"""Журнал приложения: ротация 10 файлов по 5 МБ, сокрытие секретов (T-1.2.5)."""

from __future__ import annotations

import logging
import os
from datetime import UTC, datetime, timedelta
from logging.handlers import RotatingFileHandler
from pathlib import Path

import pytest

from sbx_studio.app.logging_setup import (
    LOG_BACKUP_COUNT,
    LOG_MAX_BYTES,
    ScrubbingFilter,
    cleanup_rotated,
    log_level,
    setup_app_logging,
)
from sbx_studio.shared.scrubber import MASK, SecretScrubber
from sbx_studio.store.settings import LoggingSettings, Settings, SettingsStore


def test_rotation_limits_are_ten_files_of_five_mb() -> None:
    # app.log + 9 ролловеров = 10 файлов по 5 МБ (NFR-OBS-01).
    assert LOG_MAX_BYTES == 5 * 1024 * 1024
    assert LOG_BACKUP_COUNT == 9


def test_setup_directs_log_to_file(tmp_path: Path) -> None:
    log_file = tmp_path / "logs" / "app.log"
    log_file.parent.mkdir(parents=True)
    scrubber = SecretScrubber()
    setup_app_logging(log_file, scrubber)

    logging.getLogger("sbx_studio.test").info("hello from the core")
    for handler in logging.getLogger().handlers:
        handler.flush()

    text = log_file.read_text(encoding="utf-8")
    assert "hello from the core" in text


def test_setup_is_idempotent(tmp_path: Path) -> None:
    log_file = tmp_path / "app.log"
    scrubber = SecretScrubber()
    setup_app_logging(log_file, scrubber)
    setup_app_logging(log_file, scrubber)

    file_handlers = [
        handler
        for handler in logging.getLogger().handlers
        if isinstance(handler, RotatingFileHandler)
    ]
    assert len(file_handlers) == 1


def test_registered_secret_is_scrubbed(tmp_path: Path) -> None:
    log_file = tmp_path / "app.log"
    scrubber = SecretScrubber()
    secret = "sup3r-secret-value-42"
    scrubber.register(secret)
    setup_app_logging(log_file, scrubber)

    logging.getLogger("sbx_studio.test").info("token leaked: %s", secret)
    for handler in logging.getLogger().handlers:
        handler.flush()

    text = log_file.read_text(encoding="utf-8")
    assert secret not in text
    assert MASK in text


def test_exception_traceback_is_scrubbed(tmp_path: Path) -> None:
    """Секрет в тексте исключения не попадает в журнал (NFR-SEC-07, NFR-OBS-03).

    Дефект из ревью: фильтр переписывал только сообщение, трассировка
    форматировалась позже из exc_info мимо сокрытия.
    """
    log_file = tmp_path / "app.log"
    scrubber = SecretScrubber()
    secret = "traceback-secret-value-777"
    scrubber.register(secret)
    setup_app_logging(log_file, scrubber)

    try:
        raise RuntimeError(f"boom with {secret}")
    except RuntimeError:
        logging.getLogger("sbx_studio.test").exception("operation failed")
    for handler in logging.getLogger().handlers:
        handler.flush()

    text = log_file.read_text(encoding="utf-8")
    assert secret not in text
    assert MASK in text
    # Трассировка на месте: тип исключения виден, скрыто только значение.
    assert "RuntimeError" in text
    assert "Traceback" in text


def test_exception_args_are_scrubbed_in_traceback(tmp_path: Path) -> None:
    """Секрет в аргументах исключения тоже прячется: форматирование через %s."""
    log_file = tmp_path / "app.log"
    scrubber = SecretScrubber()
    secret = "exc-args-secret-value-888"
    scrubber.register(secret)
    setup_app_logging(log_file, scrubber)

    try:
        raise RuntimeError("boom with %s", secret)
    except RuntimeError:
        logging.getLogger("sbx_studio.test").exception("operation failed")
    for handler in logging.getLogger().handlers:
        handler.flush()

    text = log_file.read_text(encoding="utf-8")
    assert secret not in text
    assert MASK in text


def test_scrubbing_filter_replaces_pattern_like_secrets() -> None:
    scrubber = SecretScrubber()
    record = logging.LogRecord(
        name="test",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg="api_key=qwertyuiop123456 done",
        args=None,
        exc_info=None,
    )
    ScrubbingFilter(scrubber).filter(record)
    assert record.getMessage() == "api_key=*** done"


def test_rotation_produces_rolled_files(tmp_path: Path) -> None:
    log_file = tmp_path / "app.log"
    scrubber = SecretScrubber()
    # Малые пределы подставляются аргументами: механика та же, что и на 5 МБ.
    setup_app_logging(log_file, scrubber, max_bytes=400, backup_count=2)

    filler = "x" * 100
    for _ in range(10):
        logging.getLogger("sbx_studio.test").info(filler)
        for handler in logging.getLogger().handlers:
            handler.flush()

    rolled = sorted(tmp_path.glob("app.log.*"))
    assert rolled, "rotation did not produce rolled files"
    assert (tmp_path / "app.log").exists()


def test_log_level_reads_settings(tmp_path: Path) -> None:
    """Уровень корневого журнала берётся из настроек журнала (FR-APP-05)."""
    store = SettingsStore(tmp_path / "settings.json")
    assert log_level(store) == logging.INFO
    levels: tuple[tuple[str, int], ...] = (
        ("debug", logging.DEBUG),
        ("warning", logging.WARNING),
        ("error", logging.ERROR),
    )
    for value, expected in levels:

        def mutate(settings: Settings, level: str = value) -> None:
            settings.logging = LoggingSettings.model_validate({"level": level})

        store.update(mutate)
        assert log_level(store) == expected


def test_cleanup_rotated_removes_only_old_rolled_files(tmp_path: Path) -> None:
    """cleanup_rotated удаляет старые app.log.N; свежие и активный файл остаются (FR-APP-05)."""
    log_file = tmp_path / "logs" / "app.log"
    log_file.parent.mkdir(parents=True)
    now = datetime(2026, 12, 17, 12, 0, 0, tzinfo=UTC)
    old = now - timedelta(days=10)
    fresh = now - timedelta(days=1)
    files = {"app.log": fresh, "app.log.1": old, "app.log.2": fresh, "app.log.old": old}
    for name, moment in files.items():
        path = log_file.parent / name
        path.write_text(name, encoding="utf-8")
        os.utime(path, (moment.timestamp(), moment.timestamp()))

    removed = cleanup_rotated(log_file, 5, now=now)

    assert removed == 1
    assert not (log_file.parent / "app.log.1").exists()
    assert (log_file.parent / "app.log").exists()
    assert (log_file.parent / "app.log.2").exists()
    assert (log_file.parent / "app.log.old").exists()
    assert cleanup_rotated(tmp_path / "missing" / "app.log", 5, now=now) == 0


@pytest.fixture(autouse=True)
def _no_leftover_handlers(restore_root_logging: None) -> None:
    return None
