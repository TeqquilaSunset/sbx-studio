"""Настройки журнала: уровень, сроки, число операций и реакция на смену (T-3.10.5/6)."""

from __future__ import annotations

import logging
import os
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

from sbx_studio.app.composition import compose
from sbx_studio.app.logging_settings import listen_logging_settings
from sbx_studio.app.state import AppState
from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.repeat import RepeatRegistry
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import LoggingSettings, Settings, SettingsStore

REPEATABLE_TYPES = (
    "image.render",
    "image.validate",
    "image.build",
    "image.export",
    "template.load",
    "template.remove",
    "sandbox.create",
    "sandbox.start",
    "sandbox.stop",
    "sandbox.remove",
    "profile.launch",
    "cert.tls_check",
    "library.check",
)


def test_listener_applies_level_and_rotated_cleanup(tmp_path: Path) -> None:
    """Смена уровня в настройках меняет уровень корневого журнала и чистит старые файлы."""
    log_file = tmp_path / "logs" / "app.log"
    log_file.parent.mkdir(parents=True)
    old = log_file.parent / "app.log.1"
    old.write_text("old", encoding="utf-8")
    moment = datetime.now(UTC) - timedelta(days=10)
    os.utime(old, (moment.timestamp(), moment.timestamp()))
    store = SettingsStore(tmp_path / "settings.json")
    history = OperationHistory(tmp_path)
    engine = OperationEngine(EventBus(), OperationLogs(tmp_path), history, SecretScrubber())
    listen_logging_settings(
        store,
        log_file=log_file,
        scrubber=SecretScrubber(),
        history=history,
        engine=engine,
    )

    store.update(
        lambda s: setattr(
            s,
            "logging",
            LoggingSettings(level="debug", retention_days=1, max_operations=50),
        )
    )

    assert logging.getLogger().level == logging.DEBUG
    assert not old.exists()
    assert engine._max_terminal == 50

    store.replace(
        Settings(logging=LoggingSettings(level="warning", retention_days=1, max_operations=60))
    )
    assert logging.getLogger().level == logging.WARNING
    assert engine._max_terminal == 60


def test_compose_reads_logging_settings_and_registers_repeaters(
    make_state: Callable[..., AppState], tmp_path: Path
) -> None:
    """Корень композиции берёт срок и число операций из настроек и собирает реестр повтора."""
    data_dir = tmp_path / "data"
    settings = SettingsStore(data_dir / "settings.json")
    settings.replace(
        Settings(logging=LoggingSettings(level="error", retention_days=7, max_operations=42))
    )
    state = make_state(data_dir=data_dir, settings=settings, demo=True)

    composition = compose(state)

    cutoff = composition.history.retention_cutoff()
    expected = datetime.now(UTC) - timedelta(days=7)
    assert abs((expected - cutoff).total_seconds()) < 120
    assert composition.engine._max_terminal == 42
    assert isinstance(composition.repeats, RepeatRegistry)
    for op_type in REPEATABLE_TYPES:
        assert composition.repeats.has(op_type), op_type

    state.settings.update(
        lambda s: setattr(
            s,
            "logging",
            LoggingSettings(level="debug", retention_days=3, max_operations=15),
        )
    )

    assert logging.getLogger().level == logging.DEBUG
    assert composition.engine._max_terminal == 15
    cutoff = composition.history.retention_cutoff()
    expected = datetime.now(UTC) - timedelta(days=3)
    assert abs((expected - cutoff).total_seconds()) < 120
