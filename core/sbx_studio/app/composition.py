"""Корень композиции: единственное место, где пакеты соединяются (10.2, правило 1).

`compose(state)` строит службы ядра вокруг готового `AppState` и возвращает
`Composition`: объекты для слотов состояния, маршруты `/api/v1` и две точки
жизненного цикла для `app/lifecycle.py` — сопрограмма запуска (вызывается до
строки готовности) и сопрограмма остановки (после закрытия сокета, ограничена
`EXIT_SHUTDOWN_SEC` секунд).

Здесь же живёт адаптер статуса `sbx` для `/api/v1/system/status`: выявление
возможностей — один раз на старте, вне цикла событий (`asyncio.to_thread` с
таймаутом); неудача даёт предупреждение, а не падение ядра. В демо-режиме
(`state.demo`) настоящий `sbx` не запускается вовсе.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
from typing import cast

from fastapi import APIRouter
from pydantic import JsonValue

from sbx_studio.api.events import build_events_router
from sbx_studio.api.images import build_images_router
from sbx_studio.api.library import build_library_router
from sbx_studio.api.network import build_network_router
from sbx_studio.api.ops import build_operation_router
from sbx_studio.api.render import build_render_router
from sbx_studio.api.system import SbxInfo, SbxInfoProvider
from sbx_studio.app.render_ports import (
    BoundLibraryPort,
    HttpAssetFetcher,
    HttpAssetStore,
    HttpMetadataFetcher,
    library_checker,
)
from sbx_studio.app.state import AppState
from sbx_studio.catalogs.loader import load_catalogs
from sbx_studio.events.bus import EventBus
from sbx_studio.events.polling import SubscriptionPoller
from sbx_studio.events.ws import EventsHub
from sbx_studio.library.models import Image
from sbx_studio.library.service import LibraryService
from sbx_studio.library.watcher import LibraryChange
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import DEFAULT_CLEANUP_INTERVAL, OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import EventEnvelope, Operation
from sbx_studio.platform.paths import long_path
from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.render.operations import RenderService
from sbx_studio.sbx.capabilities import Capabilities, CapabilitySnapshot, make_help_probe
from sbx_studio.sbx.client import SbxApi, SbxClient
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized, Params

_logger = logging.getLogger(__name__)

API_VERSION_PREFIX = "/api/v1"

# Виды событий опроса (10.6.5); имена предложены на интеграции — в документе их не было.
TOPIC_SANDBOXES = "sandbox.updated"
TOPIC_APPROVALS = "approval.updated"
# Интервалы опроса по подписке (4.5.7): песочницы раз в 3 с, разрешения раз в 5 с.
SANDBOXES_POLL_INTERVAL_SEC = 3.0
APPROVALS_POLL_INTERVAL_SEC = 5.0

# Выявление возможностей на старте: `sbx version --json` с пробами справки.
# Предел подобран так, чтобы пусковая команда (ожидание строки готовности 15 с)
# успела увидеть результат даже на медленной машине.
CAPABILITIES_TIMEOUT_SEC = 8.0


class EventBridge:
    """Публикация в шину из любого потока.

    Наблюдатель библиотеки работает в своём потоке, чтения опроса — в потоках
    `to_thread`: публикация маршалится на цикл событий через
    `call_soon_threadsafe`, конверт вызывающему не нужен. До старта цикла и
    после его закрытия события не публикуются (ядро ещё не принимает или уже
    не принимает подписчиков).
    """

    def __init__(self, bus: EventBus) -> None:
        self._bus = bus
        self._loop: asyncio.AbstractEventLoop | None = None

    def attach(self, loop: asyncio.AbstractEventLoop) -> None:
        """Запоминает цикл событий ядра; вызывается на старте."""
        self._loop = loop

    def detach(self) -> None:
        """Отвязывает цикл: после остановки ядра событий нет."""
        self._loop = None

    def publish(self, kind: str, data: Params, *, op: str | None = None) -> EventEnvelope | None:
        data = dict(data)
        loop = self._loop
        if loop is None or loop.is_closed():
            return None
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is loop:
            return self._bus.publish(kind, data, op=op)
        try:
            loop.call_soon_threadsafe(partial(self._bus.publish, kind, data, op=op))
        except RuntimeError:  # цикл закрылся во время остановки ядра
            return None
        return None


class SbxStatus:
    """Провайдер сведений о `sbx` для `/system/status` (протокол `SbxInfoProvider`).

    Заполняется один раз на старте: выявление возможностей даёт версии и
    предупреждение (`sbx.version_mismatch`, `sbx.version_unverified`); `sbx`
    не найден или не ответил — `sbx: null` и предупреждение `sbx.not_found`.
    """

    def __init__(self) -> None:
        self._info: SbxInfo | None = None
        self._warning: Localized | None = None

    @property
    def warning(self) -> Localized | None:
        return self._warning

    def sbx_info(self) -> SbxInfo | None:
        return self._info

    def apply(self, snapshot: CapabilitySnapshot) -> None:
        server = snapshot.version.server
        self._info = SbxInfo(
            client_version=snapshot.client_version or None,
            server_version=server.version or None,
            daemon_state=server.state or None,
        )
        # Предупреждений может быть два (несовпадение версий и вне диапазона):
        # статус показывает первое — они упорядочены по важности в выявлении.
        self._warning = snapshot.warnings[0] if snapshot.warnings else None

    def fail(self, code: str) -> None:
        self._info = None
        self._warning = Localized(code=code)


class RenderGateway:
    """Служба рендера, привязанная к текущей библиотеке.

    Каталог кита живёт в `<библиотека>/.studio`, а текущая библиотека может
    смениться на ходу: при смене корня служба пересобирается с новыми портами.
    Порты входов привязываются к библиотеке, снятой один раз при создании
    службы: операция из очереди читает образы и пишет кит в одну и ту же
    библиотеку, даже если текущая сменилась, пока служба ждала очереди.
    В демо-режиме сетевые порты не подаются: рендер работает, ассеты помечаются
    «missing», обращений к сети нет (NFR-PKG-05).
    """

    def __init__(
        self,
        *,
        engine: OperationEngine,
        library: LibraryService,
        data_dir: Path,
        demo: bool,
        scrubber: SecretScrubber,
    ) -> None:
        self._engine = engine
        self._library = library
        self._data_dir = data_dir
        self._demo = demo
        self._scrubber = scrubber
        self._cached: tuple[Path, RenderService] | None = None

    def _service(self) -> RenderService:
        bound = self._library.current()
        root = bound.root / ".studio"
        if self._cached is None or self._cached[0] != root:
            self._cached = (
                root,
                RenderService(
                    engine=self._engine,
                    library=BoundLibraryPort(bound),
                    catalog=load_catalogs(),
                    # Prefixed root: render does not import platform (contract 10.2),
                    # the long path (NFR-CMP-04) is set by the one who passes the directory.
                    studio_dir=Path(long_path(root)),
                    asset_store=HttpAssetStore(self._data_dir / "assets"),
                    asset_fetcher=None if self._demo else HttpAssetFetcher(scrubber=self._scrubber),
                    metadata_fetcher=None
                    if self._demo
                    else HttpMetadataFetcher(scrubber=self._scrubber),
                    library_checker=library_checker(self._library),
                ),
            )
        return self._cached[1]

    async def submit_render(self, name: str) -> Operation:
        return await self._service().submit_render(name)

    async def submit_validate(self, name: str) -> Operation:
        return await self._service().submit_validate(name)

    async def submit_library_check(self) -> Operation:
        return await self._service().submit_library_check()

    def ensure_image(self, name: str) -> Image:
        return self._service().ensure_image(name)

    def read_manifest(self, name: str) -> dict[str, object]:
        return self._service().read_manifest(name)


@dataclass
class _SandboxFeed:
    """Выборка списка песочниц для опроса по подписке; публикация при изменении."""

    bridge: EventBridge
    api: SbxApi
    last: list[JsonValue] = field(default_factory=list)

    async def fetch(self) -> None:
        summaries = await asyncio.to_thread(self.api.list_sandboxes)
        data = cast(
            list[JsonValue],
            [summary.model_dump(mode="json", by_alias=True) for summary in summaries],
        )
        if data == self.last:
            return  # без изменений событие не повторяется
        self.last = data
        self.bridge.publish(TOPIC_SANDBOXES, {"sandboxes": data})


@dataclass
class _ApprovalsFeed:
    """Входящие разрешения: источника в CLI этапа 1 нет (FR-NET-08 — версия 0.2).

    Механизм опроса подключён и отдаёт подписчику пустой список один раз;
    когда в адаптере появится команда чтения разрешений, здесь добавится выборка.
    """

    bridge: EventBridge
    sent: bool = False

    async def fetch(self) -> None:
        if self.sent:
            return
        self.sent = True
        self.bridge.publish(TOPIC_APPROVALS, {"approvals": []})


@dataclass
class Composition:
    """Всё, что корень композиции передаёт службе запуска и состоянию."""

    engine: OperationEngine
    bus: EventBus
    hub: EventsHub
    logs: OperationLogs
    history: OperationHistory
    library_service: LibraryService
    render: RenderGateway
    sbx_provider: SbxInfoProvider
    routers: list[APIRouter]
    startup: Callable[[], Awaitable[None]]
    shutdown: Callable[[], Awaitable[None]]


def compose(
    state: AppState,
    *,
    sbx_api: SbxApi | None = None,
    network_ports: bool | None = None,
) -> Composition:
    """Собирает службы ядра; вызывается службой запуска после создания состояния.

    `sbx_api` — точка подмены для тестов (поддельный `sbx`); без неё настоящий
    клиент создаётся здесь. В демо-режиме клиент не создаётся вовсе.
    `network_ports` отключает сетевые порты рендера (загрузку ассетов и живые
    метаданные) — герметичные тесты и окружения без сети; по умолчанию порты
    есть всюду, кроме демо-режима.
    """
    bus = EventBus()
    bridge = EventBridge(bus)
    logs = OperationLogs(state.config.data_dir)
    history = OperationHistory(state.config.data_dir)
    engine = OperationEngine(bus, logs, history, state.scrubber)
    hub = EventsHub(bus)
    library = LibraryService(state.settings)
    render = RenderGateway(
        engine=engine,
        library=library,
        data_dir=state.config.data_dir,
        demo=state.demo or network_ports is False,
        scrubber=state.scrubber,
    )
    status = SbxStatus()

    def on_library_change(change: LibraryChange) -> None:
        # Событие `library.changed` (10.7.5): библиотека, файлы и новые хеши.
        bridge.publish(
            "library.changed",
            {
                "library": change.library,
                "files": cast(list[JsonValue], change.files),
                **change.data,
            },
        )

    library.set_change_handler(on_library_change)

    capabilities: Capabilities | None = None
    pollers: list[SubscriptionPoller] = []
    if not state.demo:
        runner: ProcessRunner | None = None
        if sbx_api is not None:
            client = sbx_api
        else:
            runner = ProcessRunner()
            client = SbxClient(runner=runner)
        capabilities = _make_capabilities(state.config.data_dir, client, runner)
        pollers = [
            SubscriptionPoller(
                TOPIC_SANDBOXES,
                SANDBOXES_POLL_INTERVAL_SEC,
                bus.subscriber_count,
                _SandboxFeed(bridge, client).fetch,
            ),
            SubscriptionPoller(
                TOPIC_APPROVALS,
                APPROVALS_POLL_INTERVAL_SEC,
                bus.subscriber_count,
                _ApprovalsFeed(bridge).fetch,
            ),
        ]

    prune_task: asyncio.Task[None] | None = None

    async def discover_sbx() -> None:
        """Выявление возможностей — вне цикла событий, с таймаутом (10.5.4)."""
        if capabilities is None:
            return  # демо-режим: sbx: null без предупреждения, CLI не запускается
        try:
            snapshot = await asyncio.wait_for(
                asyncio.to_thread(capabilities.discover), CAPABILITIES_TIMEOUT_SEC
            )
        except TimeoutError:
            _logger.warning("sbx discovery did not finish in %.1f s", CAPABILITIES_TIMEOUT_SEC)
            status.fail("sbx.not_found")
        except Exception as error:  # не найден, сломан, несовместим — ядро продолжает
            _logger.warning("sbx discovery failed: %s: %s", type(error).__name__, error)
            status.fail("sbx.not_found")
        else:
            status.apply(snapshot)

    async def startup() -> None:
        """До строки готовности: восстановление, история, слежение, `sbx`, опрос."""
        nonlocal prune_task
        bridge.attach(asyncio.get_running_loop())
        # Восстановление операций — синхронно и быстро (файл истории), до готовности.
        engine.restore()
        await history.start()  # очистка журналов уводится в поток самой историей
        prune_task = asyncio.get_running_loop().create_task(_prune_loop(engine, history))
        await asyncio.to_thread(library.start_watching)
        await discover_sbx()
        for poller in pollers:
            poller.start()

    async def shutdown() -> None:
        """После закрытия сокета: опрос, суточная задача, история, слежение."""
        for poller in pollers:
            await poller.stop()
        if prune_task is not None:
            prune_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await prune_task
        await history.stop()
        # Наблюдатели библиотеки — потоки: остановка в потоке, чтобы не блокировать цикл.
        await asyncio.to_thread(library.stop_watching)
        bridge.detach()

    return Composition(
        engine=engine,
        bus=bus,
        hub=hub,
        logs=logs,
        history=history,
        library_service=library,
        render=render,
        sbx_provider=status,
        routers=_versioned_routers(engine, hub, library, render),
        startup=startup,
        shutdown=shutdown,
    )


async def _prune_loop(engine: OperationEngine, history: OperationHistory) -> None:
    """Суточная уборка архива операций — рядом с очисткой файлов истории (5.5)."""
    while True:
        await asyncio.sleep(DEFAULT_CLEANUP_INTERVAL)
        removed = engine.prune_archived(history.retention_cutoff())
        if removed:
            _logger.info("pruned %d archived operations older than retention", removed)


def _make_capabilities(
    data_dir: Path, client: SbxApi, runner: ProcessRunner | None
) -> Capabilities:
    """Выявление возможностей: с пробами справки и кешем для настоящего клиента."""
    if runner is not None and isinstance(client, SbxClient):
        probe = make_help_probe(runner, client.prefix())
        return Capabilities(client=client, probe=probe, cache_dir=data_dir)
    # Подменный клиент (тесты): пробы справки и кеш не нужны.
    return Capabilities(client=client)


def _versioned_routers(
    engine: OperationEngine, hub: EventsHub, library: LibraryService, render: RenderGateway
) -> list[APIRouter]:
    """Маршруты `/api/v1`: операции, события, библиотека, сеть, образы, рендер.

    Сборщики дают роутеры без префикса; версию добавляет здесь же общий роутер.
    Проверка библиотеки как операция — единая, службы рендера
    (`RenderService.submit_library_check`), своей подачи в композиции нет.
    """
    versioned = APIRouter()
    versioned.include_router(build_operation_router(engine, engine.logs), prefix=API_VERSION_PREFIX)
    versioned.include_router(build_events_router(hub), prefix=API_VERSION_PREFIX)
    versioned.include_router(
        build_library_router(library, render.submit_library_check), prefix=API_VERSION_PREFIX
    )
    versioned.include_router(build_network_router(library), prefix=API_VERSION_PREFIX)
    versioned.include_router(build_images_router(library), prefix=API_VERSION_PREFIX)
    # Гейтвей привязывает службу рендера к текущей библиотеке и повторяет
    # поверхность `RenderOperations` — её же реализует сама служба рендера.
    versioned.include_router(build_render_router(render), prefix=API_VERSION_PREFIX)
    return [versioned]
