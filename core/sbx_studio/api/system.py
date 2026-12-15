"""Состояние ядра и остановка: `/api/v1/system/status` и `/api/v1/system/exit`.

Модель `SbxInfo` и протокол `SbxInfoProvider` — стык с пакетом sbx: пакет sbx
импортировать api не может, поэтому адаптер для статуса заводится на интеграции
(в корне композиции или cli) и удовлетворяет протоколу.
"""

from __future__ import annotations

from typing import Protocol

from fastapi import APIRouter, BackgroundTasks

from sbx_studio.api.deps import BootstrapDep, StateDep
from sbx_studio.shared.models import CamelModel, UtcDateTime
from sbx_studio.shared.text import Localized

router = APIRouter(prefix="/api/v1/system", tags=["system"])


class SbxInfo(CamelModel):
    """Сведения о `sbx` для статуса; заполняет провайдер пакета sbx."""

    client_version: str | None = None
    server_version: str | None = None
    daemon_state: str | None = None


class SbxInfoProvider(Protocol):
    """Провайдер сведений о `sbx` для статуса; неудача — `None` без исключения.

    `warning` — предупреждение окружения (`sbx.not_found`, `sbx.version_mismatch`,
    `sbx.version_unverified`): код и параметры, текст собирает интерфейс.
    """

    def sbx_info(self) -> SbxInfo | None: ...

    @property
    def warning(self) -> Localized | None: ...


class SystemStatus(CamelModel):
    """Состояние ядра для каркаса интерфейса (FR-APP-04)."""

    version: str
    demo: bool
    pid: int
    port: int
    started_at: UtcDateTime
    sbx: SbxInfo | None = None
    warning: Localized | None = None
    dev_origin: str | None = None


@router.get("/status", response_model=SystemStatus)
def status(state: StateDep) -> SystemStatus:
    """Состояние ядра; блок про `sbx` появляется, когда подключён провайдер."""
    provider = state.sbx_provider
    sbx = provider.sbx_info() if provider is not None else None
    warning = provider.warning if provider is not None else None
    return SystemStatus(
        version=state.version,
        demo=state.demo,
        pid=state.pid,
        port=state.port,
        started_at=state.started_at,
        sbx=sbx,
        warning=warning,
        dev_origin=state.config.dev_origin,
    )


@router.post("/exit", status_code=202)
def exit_app(
    background: BackgroundTasks, state: StateDep, _bootstrap: BootstrapDep
) -> dict[str, str]:
    """Остановка ядра с пропуском запуска; ответ уходит раньше, чем сервер закрывается.

    Ядро отменяет операции и закрывается не дольше 5 секунд (NFR-REL-07, 10.3.4).
    """
    background.add_task(state.request_exit)
    return {}
