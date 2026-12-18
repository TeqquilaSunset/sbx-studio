"""Применение настроек журнала при смене настроек (FR-OPS-07, FR-APP-05).

Уровень корневого журнала, срок хранения ротированных файлов и истории,
предел числа терминальных операций в памяти. При старте уровень и очистку
применяет `app/lifecycle.py`, а срок и предел читает корень композиции;
здесь — та же реакция на успешное обновление `SettingsStore`.
"""

from __future__ import annotations

import logging
from pathlib import Path

from sbx_studio.app.logging_setup import cleanup_rotated, log_level, setup_app_logging
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import Settings, SettingsStore

_logger = logging.getLogger(__name__)


def apply_logging_settings(
    settings: Settings,
    *,
    store: SettingsStore,
    log_file: Path,
    scrubber: SecretScrubber,
    history: OperationHistory,
    engine: OperationEngine,
) -> None:
    """Применяет параметры журнала после смены настроек (FR-OPS-07, FR-APP-05).

    Уровень меняется сразу перенастройкой корневого журнала; срок — очисткой
    файлов `app.log.N` и истории в фоне; число операций — пределом памяти.
    """
    setup_app_logging(log_file, scrubber, level=log_level(store))
    cleanup_rotated(log_file, settings.logging.retention_days)
    history.configure(settings.logging.retention_days)
    engine.configure_max_terminal(settings.logging.max_operations)


def listen_logging_settings(
    store: SettingsStore,
    *,
    log_file: Path,
    scrubber: SecretScrubber,
    history: OperationHistory,
    engine: OperationEngine,
) -> None:
    """Регистрирует применение параметров журнала на успешное обновление настроек."""

    def on_change(settings: Settings) -> None:
        try:
            apply_logging_settings(
                settings,
                store=store,
                log_file=log_file,
                scrubber=scrubber,
                history=history,
                engine=engine,
            )
        except Exception:
            _logger.exception("applying logging settings failed")

    store.add_listener(on_change)


__all__ = ["apply_logging_settings", "listen_logging_settings"]
