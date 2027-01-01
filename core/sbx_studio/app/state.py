"""Состояние службы: то, что корень композиции передаёт каркасу API.

Сюда подключаются службы других пакетов, когда они появятся: двигатель операций,
шина событий, библиотека, провайдер сведений о `sbx`. Объекты принимаются готовыми
(аргументы `serve`); протоколы пакетов events и ops — стыки с их контрактами.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any, Protocol

from sbx_studio.api.archive import ArchiveControl
from sbx_studio.api.disk import DiskCare
from sbx_studio.api.log_level import LogLevelControl
from sbx_studio.api.maintenance import MaintenanceControl
from sbx_studio.api.sbx_settings import SbxSettingsControl
from sbx_studio.api.security import SecurityPolicy
from sbx_studio.api.system import DaemonControl, SbxInfoProvider, SystemResourcesProvider
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.ops.models import EventEnvelope
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Params
from sbx_studio.store.settings import SettingsStore


class OperationEngineLike(Protocol):
    """Стык с двигателем операций (WP-1.4): при выходе отменяются все операции."""

    def cancel_all(self) -> Any:
        """Отмена всех активных операций; может быть сопрограммой."""
        ...


class EventBusLike(Protocol):
    """Стык с шиной событий (WP-1.4): публикация события по контракту пакета events."""

    def publish(self, kind: str, data: Params, *, op: str | None = None) -> EventEnvelope: ...


class AppState:
    """Общее состояние одного запуска ядра; доступно обработчикам через `api/deps.py`."""

    def __init__(
        self,
        *,
        version: str,
        config: AppConfig,
        settings: SettingsStore,
        auth: AuthService,
        scrubber: SecretScrubber,
        policy: SecurityPolicy,
        port: int,
        started_at: datetime,
        webui_dir: Path | None = None,
    ) -> None:
        self.version = version
        self.config = config
        self.settings = settings
        self.auth = auth
        self.scrubber = scrubber
        self.policy = policy
        self.port = port
        self.started_at = started_at
        self.pid: int = 0  # заполняет служба запуска после старта процесса
        # Точки подключения других пакетов; до интеграции — None.
        self.engine: OperationEngineLike | None = None
        self.bus: EventBusLike | None = None
        self.library_service: Any | None = None
        self.sbx_provider: SbxInfoProvider | None = None
        # Ресурсы машины и занятость песочниц (T-3.14.13); до интеграции — None.
        self.system_resources: SystemResourcesProvider | None = None
        # Управление демоном `sbx` (T-3.6.1); до интеграции — None.
        self.daemon_control: DaemonControl | None = None
        # Пакет 3.6 (T-3.6.2…T-3.6.11): занятое место и скорость записи, уровень
        # журнала демона, диагностический архив, настройки `sbx`, выход, обновление
        # и сброс; до подключения служб — None (маршруты отвечают 503).
        self.disk_care: DiskCare | None = None
        self.log_level_control: LogLevelControl | None = None
        self.archive_service: ArchiveControl | None = None
        self.sbx_settings: SbxSettingsControl | None = None
        self.maintenance: MaintenanceControl | None = None
        if webui_dir is None:
            from sbx_studio import webui as webui_package

            webui_dir = Path(webui_package.__file__).parent
        self.webui_dir = webui_dir
        # Крюк остановки, который ставит служба запуска (app/lifecycle.py).
        self._exit_hook: Callable[[], None] | None = None

    @property
    def demo(self) -> bool:
        """Демо-режим: флаг запуска или настройка (раздел 10.12)."""
        return self.config.demo or self.settings.data.demo

    def request_exit(self) -> None:
        """Просит службу остановиться; вызывается точкой `/api/v1/system/exit`."""
        if self._exit_hook is not None:
            self._exit_hook()

    def attach_exit_hook(self, hook: Callable[[], None]) -> None:
        """Служба запуска ставит здесь свою остановку сервера."""
        self._exit_hook = hook
