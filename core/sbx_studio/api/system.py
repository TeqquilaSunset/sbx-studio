"""Состояние ядра, остановка и управление демоном: `/api/v1/system/*`.

Модель `SbxInfo`, протоколы `SbxInfoProvider` и `DaemonControl` — стыки с
пакетами sbx и diagnostics: они импортировать api не могут, поэтому службы
заводятся на интеграции (в корне композиции) и удовлетворяют протоколам.
Логики в маршрутах нет: подача операции — вызов метода службы.
"""

from __future__ import annotations

from typing import Literal, Protocol, cast

from fastapi import APIRouter, BackgroundTasks

from sbx_studio.api.deps import BootstrapDep, StateDep
from sbx_studio.api.errors import ApiError, from_service
from sbx_studio.ops.models import Operation
from sbx_studio.sandboxes.resources import SystemResources
from sbx_studio.shared.models import CamelModel, UtcDateTime
from sbx_studio.shared.problems import CodeError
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


class SystemResourcesProvider(Protocol):
    """Стык ресурсов машины и занятости песочниц (T-3.14.13, FR-REG-13).

    Службу заводит корень композиции (`sandboxes.resources.ResourcesService`);
    маршрут только спрашивает её.
    """

    def resources(self) -> SystemResources: ...


@router.get("/resources", response_model=SystemResources)
def resources(state: StateDep) -> SystemResources:
    """Ресурсы машины и сумма по работающим песочницам; без sbx `used` = null."""
    provider = state.system_resources
    if provider is None:
        raise ApiError(503, "system.no_sbx", technical="resources service is unavailable")
    try:
        return cast(SystemResources, provider.resources())
    except CodeError as error:
        raise from_service(error) from error


@router.post("/exit", status_code=202)
def exit_app(
    background: BackgroundTasks, state: StateDep, _bootstrap: BootstrapDep
) -> dict[str, str]:
    """Остановка ядра с пропуском запуска; ответ уходит раньше, чем сервер закрывается.

    Ядро отменяет операции и закрывается не дольше 5 секунд (NFR-REL-07, 10.3.4).
    """
    background.add_task(state.request_exit)
    return {}


class DaemonControl(Protocol):
    """Стык управления демоном (FR-DIA-07): службу заводит корень композиции."""

    def submit(self, action: str) -> Operation:
        """Подаёт операцию `system.daemon.<action>`; без `sbx` — `system.no_sbx`."""


class DaemonActionBody(CamelModel):
    """Действие с демоном: `start`, `restart` или `stop`."""

    action: Literal["start", "restart", "stop"]


@router.post("/daemon", status_code=202, response_model=Operation)
async def control_daemon(body: DaemonActionBody, state: StateDep) -> Operation:
    """Подать операцию управления демоном; без `sbx` — 503 `system.no_sbx`.

    Обработчик асинхронный: подача операции ставит задачу в цикл событий,
    из пула потоков планировщик двигателя её не видит (10.6.3).
    """
    control = state.daemon_control
    if control is None:
        raise ApiError(503, "system.no_sbx", technical="sbx client is unavailable")
    try:
        return cast(Operation, control.submit(body.action))
    except CodeError as error:
        if error.body.code != "system.no_sbx":
            raise
        raise ApiError(
            503,
            error.body.code,
            technical=error.body.technical or "sbx client is unavailable",
        ) from error
