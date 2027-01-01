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
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
from typing import cast

from fastapi import APIRouter
from pydantic import JsonValue

from sbx_studio.api.events import build_events_router
from sbx_studio.api.images import build_images_router
from sbx_studio.api.library import build_library_router
from sbx_studio.api.maintenance import router as maintenance_router
from sbx_studio.api.network import build_network_router
from sbx_studio.api.ops import build_operation_router
from sbx_studio.api.render import build_render_router
from sbx_studio.api.sandboxes import sandbox_summaries_json
from sbx_studio.api.sbx_settings import registry_router
from sbx_studio.api.sbx_settings import router as sbx_settings_router
from sbx_studio.api.system import DaemonControl, SbxInfo, SbxInfoProvider
from sbx_studio.app.alerts_part import SANDBOX_OPERATION_TYPES, build_alerts_part
from sbx_studio.app.catalog_part import build_catalog_part
from sbx_studio.app.certificates_part import build_certificates_part
from sbx_studio.app.company_part import build_company_part
from sbx_studio.app.demo import (
    DemoAssetFetcher,
    demo_sbx_api,
    ensure_demo_library,
)
from sbx_studio.app.diagnostics_part import build_diagnostics_part, client_path_of, store_health
from sbx_studio.app.disk_part import build_disk_part
from sbx_studio.app.distribution_part import build_distribution_part
from sbx_studio.app.environment_part import build_environment_part
from sbx_studio.app.image_actions_part import build_image_actions_part
from sbx_studio.app.launch_part import build_launch_part
from sbx_studio.app.logging_settings import listen_logging_settings
from sbx_studio.app.login_part import build_login_part
from sbx_studio.app.maintenance_part import build_maintenance_part
from sbx_studio.app.mcp_part import build_mcp_part
from sbx_studio.app.network_part import build_network_part
from sbx_studio.app.onboarding_part import build_onboarding_part
from sbx_studio.app.paths import AppPaths
from sbx_studio.app.pipeline_part import build_pipeline_part
from sbx_studio.app.profiles_part import build_profiles_part
from sbx_studio.app.providers_part import build_providers_part
from sbx_studio.app.proxy_settings import listen_proxy_bypass
from sbx_studio.app.pty_part import build_pty_part
from sbx_studio.app.render_ports import (
    BoundLibraryPort,
    HttpAssetFetcher,
    HttpAssetStore,
    HttpMetadataFetcher,
    library_checker,
)
from sbx_studio.app.sandboxes_part import build_sandboxes_part
from sbx_studio.app.sbx_settings_part import build_sbx_settings_part
from sbx_studio.app.secrets_part import build_secrets_part
from sbx_studio.app.skills_part import build_skills_part
from sbx_studio.app.state import AppState
from sbx_studio.app.stores_part import build_stores_part
from sbx_studio.app.volumes_part import build_volumes_part
from sbx_studio.catalogs.loader import load_catalogs
from sbx_studio.certificates.service import CertificateService
from sbx_studio.diagnostics.daemon import DaemonService
from sbx_studio.distribution.service import DistributionService
from sbx_studio.events.bus import EventBus
from sbx_studio.events.polling import SubscriptionPoller
from sbx_studio.events.ws import EventsHub
from sbx_studio.launch.service import LaunchService
from sbx_studio.library.image_actions import ImageActions
from sbx_studio.library.models import Image
from sbx_studio.library.service import LibraryService
from sbx_studio.library.watcher import LibraryChange
from sbx_studio.network.approvals import ApprovalView
from sbx_studio.onboarding.state import mark_demo_completed
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.history import DEFAULT_CLEANUP_INTERVAL, OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import ACTIVE_STATUSES, EventEnvelope, Operation, OperationStatus
from sbx_studio.ops.repeat import RepeatRegistry
from sbx_studio.pipeline.service import PipelineService
from sbx_studio.platform.credentials import CredentialStore, KeyringCredentialStore
from sbx_studio.platform.paths import long_path
from sbx_studio.platform.processes import ProcessRunner
from sbx_studio.registry.launches import LaunchRecordStore
from sbx_studio.registry.publications import PublicationStore
from sbx_studio.registry.resolution import DefaultRegistryReleaseResolver
from sbx_studio.render.file import RenderFile
from sbx_studio.render.operations import RenderRevision, RenderService
from sbx_studio.render.ports import AssetFetcher, MetadataFetcher
from sbx_studio.render.sources import SourceInputs
from sbx_studio.sandboxes.resources import ResourcesService
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.sbx import SbxError
from sbx_studio.sbx.capabilities import Capabilities, CapabilitySnapshot, make_help_probe
from sbx_studio.sbx.client import SbxApi, SbxClient
from sbx_studio.shared.problems import CodeError, Issue
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized, Params
from sbx_studio.shell.shortcuts import ShortcutService, profiles_title_lookup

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


class _UnavailableCredentialStore:
    """Хранилище учётных данных-заглушка для демо-режима: keyring не трогает."""

    def available(self) -> bool:
        return False

    def get(self, key: str) -> str | None:
        del key
        return None

    def set(self, key: str, value: str) -> None:
        del key, value
        raise RuntimeError("credential store is unavailable in demo")

    def delete(self, key: str) -> None:
        del key
        raise RuntimeError("credential store is unavailable in demo")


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
    Сетевые порты выбирает корень композиции: без сети (тесты, окружения без
    сети) портов нет вовсе — ассеты помечаются «missing»; в демо-режиме подаётся
    имитация загрузки `DemoAssetFetcher`, обращений к сети нет (NFR-PKG-05).
    """

    def __init__(
        self,
        *,
        engine: OperationEngine,
        library: LibraryService,
        data_dir: Path,
        asset_fetcher: AssetFetcher | None,
        metadata_fetcher: MetadataFetcher | None,
        scrubber: SecretScrubber,
        verify_assets: bool = True,
    ) -> None:
        self._engine = engine
        self._library = library
        self._data_dir = data_dir
        self._asset_fetcher = asset_fetcher
        self._metadata_fetcher = metadata_fetcher
        self._scrubber = scrubber
        self._verify_assets = verify_assets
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
                    # Длинный путь (NFR-CMP-04) ставит тот, кто передаёт каталог:
                    # рендер не импортирует platform (контракт 10.2).
                    studio_dir=Path(long_path(root)),
                    asset_store=HttpAssetStore(self._data_dir / "assets"),
                    asset_fetcher=self._asset_fetcher,
                    metadata_fetcher=self._metadata_fetcher,
                    library_checker=library_checker(bound),
                    verify_assets=self._verify_assets,
                    scrubber=self._scrubber,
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

    def read_manifest(self, name: str, revision: RenderRevision = "current") -> dict[str, object]:
        return self._service().read_manifest(name, revision)

    def read_file(
        self, name: str, relative: str, revision: RenderRevision = "current"
    ) -> RenderFile:
        return self._service().read_file(name, relative, revision)

    def kit_dir(self, name: str) -> Path:
        return self._service().kit_dir(name)

    def asset_cached(self, digest: str) -> bool:
        return self._service().asset_cached(digest)

    def asset_ready(self, name: str, target: str, digest: str, algorithm: str) -> bool:
        return self._service().asset_ready(name, target, digest, algorithm)

    def validate_image(self, name: str) -> list[Issue]:
        return self._service().validate_image(name)

    def source_inputs(self, name: str) -> SourceInputs:
        return self._service().source_inputs(name)

    def validate_tool_overrides(self, name: str, overrides: Mapping[str, str]) -> None:
        self._service().validate_tool_overrides(name, overrides)

    async def run_in_operation(
        self,
        ctx: OperationContext,
        name: str,
        *,
        tool_overrides: Mapping[str, str] | None = None,
    ) -> None:
        await self._service().run_in_operation(ctx, name, tool_overrides=tool_overrides)


@dataclass
class _SandboxFeed:
    """Выборка списка песочниц для опроса по подписке; публикация при изменении."""

    bridge: EventBridge
    api: SbxApi
    last: list[JsonValue] = field(default_factory=list)

    async def fetch(self) -> None:
        summaries = await asyncio.to_thread(self.api.list_sandboxes)
        data = sandbox_summaries_json(summaries)
        if data == self.last:
            return  # без изменений событие не повторяется
        self.last = data
        self.bridge.publish(TOPIC_SANDBOXES, {"sandboxes": data})


@dataclass
class _ApprovalsFeed:
    """Выборка входящих разрешений для опроса по подписке (FR-NET-08).

    На каждой выборке подписчикам переиздаётся весь список (`data.approvals`,
    модели в JSON); событие по изменению не фильтруется — снимок нужен и
    переподключившемуся клиенту. Ошибка выборки цикл не прерывает: переиздаётся
    последний успешный список, а пока успешной выборки не было, публикация
    пропускается (пустой список означал бы «запросов нет»).
    """

    bridge: EventBridge
    approvals: Callable[[], list[ApprovalView]]
    last: list[JsonValue] | None = None

    async def fetch(self) -> None:
        try:
            views = await asyncio.to_thread(self.approvals)
            data = [cast(JsonValue, view.model_dump(mode="json", by_alias=True)) for view in views]
        except Exception:
            if self.last is None:
                return
            data = self.last
        self.last = data
        self.bridge.publish(TOPIC_APPROVALS, {"approvals": data})


class _LateApprovals:
    """Отложенный источник разрешений для «Доктора».

    Служба `network.approvals` собирается после части «Доктор» (ей нужна служба
    здоровья): порт подключается после сборки части «Сеть», до этого проверка
    `approvals` видит пустой список.
    """

    def __init__(self) -> None:
        self.source: Callable[[], list[ApprovalView]] | None = None

    def pending(self) -> list[object]:
        source = self.source
        return list(source()) if source is not None else []


@dataclass
class Composition:
    """Всё, что корень композиции передаёт службе запуска и состоянию."""

    engine: OperationEngine
    bus: EventBus
    hub: EventsHub
    logs: OperationLogs
    history: OperationHistory
    repeats: RepeatRegistry
    library_service: LibraryService
    render: RenderGateway
    sbx_provider: SbxInfoProvider
    daemon_control: DaemonControl | None
    routers: list[APIRouter]
    startup: Callable[[], Awaitable[None]]
    shutdown: Callable[[], Awaitable[None]]


def compose(
    state: AppState,
    *,
    sbx_api: SbxApi | None = None,
    network_ports: bool | None = None,
    credentials: CredentialStore | None = None,
) -> Composition:
    """Собирает службы ядра; вызывается службой запуска после создания состояния.

    `sbx_api` — точка подмены для тестов (поддельный `sbx`); без неё настоящий
    клиент создаётся здесь. `credentials` — точка подмены хранилища учётных
    данных ОС для тестов; по умолчанию настоящее хранилище (в демо-режиме
    хранилище ОС не подключается, чтобы не трогать машину). В демо-режиме (10.12)
    настоящий CLI не запускается вовсе: клиент — `FakeSbx` на записанных ответах
    (подмена `sbx_api` действует и в демо), библиотека — копия
    `fixtures/demo-library` в каталоге данных, загрузка ассетов — имитация
    `DemoAssetFetcher` (NFR-PKG-05: сети нет). `network_ports` отключает сетевые
    порты рендера (загрузку ассетов и живые метаданные) — герметичные тесты и
    окружения без сети; по умолчанию порты есть всюду, кроме демо-режима.
    """
    bus = EventBus()
    bridge = EventBridge(bus)
    logging_settings = state.settings.data.logging
    logs = OperationLogs(state.config.data_dir)
    history = OperationHistory(
        state.config.data_dir,
        retention_days=logging_settings.retention_days,
        scrubber=state.scrubber,
    )
    engine = OperationEngine(
        bus,
        logs,
        history,
        state.scrubber,
        max_terminal=logging_settings.max_operations,
    )
    hub = EventsHub(bus)
    library = LibraryService(state.settings)
    render = RenderGateway(
        engine=engine,
        library=library,
        data_dir=state.config.data_dir,
        asset_fetcher=_asset_fetcher(state, network_ports),
        metadata_fetcher=_metadata_fetcher(state, network_ports),
        scrubber=state.scrubber,
        # Ассеты демо — имитация, их хеши каталога не повторяют (10.12).
        verify_assets=not state.demo,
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
    client: SbxApi | None = None
    if state.demo:
        # Демо-режим: настоящий CLI не запускается вовсе; клиент — FakeSbx на
        # записанных ответах (или подмена тестов). Статус, опрос песочниц и
        # события работают на записях; выявление возможностей ограничено
        # таблицей — пробы справки и кеш демо не нужны.
        client = sbx_api
        if client is None:
            try:
                client = demo_sbx_api()
            except CodeError as error:
                # Данных демо нет (некорректная упаковка): ядро живёт, статус —
                # `sbx: null` без предупреждения, как в прежнем демо-режиме.
                _logger.warning("demo sbx is unavailable: %s", error.body.technical)
        if client is not None:
            capabilities = Capabilities(client=client)
    else:
        runner: ProcessRunner | None = None
        if sbx_api is not None:
            client = sbx_api
        else:
            runner = ProcessRunner(scrubber=state.scrubber)
            client = SbxClient(runner=runner)
        capabilities = _make_capabilities(state.config.data_dir, client, runner)
    # Вход в Docker (FR-ONB-04): служба, маршруты и закрытие сессии на остановке.
    login = build_login_part(state, publish=bridge.publish, client=client)

    def sandbox_ops_busy() -> bool:
        """Активна ли операция, создающая сборочные песочницы приложения."""
        for status in ACTIVE_STATUSES:
            for operation in engine.list(limit=100, status=status):
                if operation.type in SANDBOX_OPERATION_TYPES:
                    return True
        return False

    # Порт разрешений для «Доктора»: служба network.approvals собирается позже
    # части «Доктор», источник подключается после сборки части «Сеть» (T-3.2.1).
    late_approvals = _LateApprovals()

    # Хранилище учётных данных ОС: в демо-режиме не подключается, чтобы не
    # трогать машину; подмена — для тестов (общая для профилей и хранилищ).
    os_credentials: CredentialStore = (
        credentials
        if credentials is not None
        else (_UnavailableCredentialStore() if state.demo else KeyringCredentialStore())
    )

    # Части «Сертификаты» (T-2.7.14/15/17) и «Профили запуска» (T-2.4)
    # собираются до «Доктора»: их данные читают проверки портов профилей,
    # пароля сервера агента и сертификатов в песочницах (T-3.14.19).
    certificates = build_certificates_part(engine=engine, client=client, library=library)
    profiles = build_profiles_part(
        state,
        client=client,
        library=library,
        credentials=os_credentials,
        shortcuts=lambda service: ShortcutService(
            desktop_executable=state.config.desktop_executable,
            desktop_args=state.config.desktop_args,
            profile_title=profiles_title_lookup(service),
        ),
    )

    # Часть «Доктор» (T-2.1.12): служба здоровья, роутер, слежение за журналом
    # демона. Сборщик китов подключает свой слайс; строка builder — unknown.
    diagnostics = build_diagnostics_part(
        client=client,
        client_path=client_path_of(client),
        capabilities=capabilities,
        library=library,
        data_dir=state.config.data_dir,
        demo=state.demo,
        bus=bus,
        publish=bridge.publish,
        approvals=late_approvals.pending,
        sandboxes_busy=sandbox_ops_busy,
        stores=lambda: store_health(stores.service.list_stores()),
        settings=state.settings,
        profiles=profiles.service,
        certificates=certificates.service,
        scrubber=state.scrubber,
    )

    # Часть «Управление демоном» (T-3.6.1, FR-DIA-07): операции start/restart/stop
    # и однократный автозапуск при старте ядра. В демо-режиме операции завершаются
    # успехом без вызова CLI; маршрут — общий `/api/v1/system/daemon`.
    daemon = DaemonService(
        client=client,
        engine=engine,
        health=diagnostics.service,
        settings=state.settings,
        capabilities=capabilities,
        demo=state.demo,
    )

    # --- пакет 3.6: место, скорость, журнал, архив -----------------------------
    # Часть T-3.6.2/3.6.3/3.6.4/3.6.7 (FR-DIA-05/04/11/09): службы места и
    # скорости, уровня журнала демона и диагностического архива; строки
    # «Доктора» log_level живёт в самой службе здоровья (health.py). Слоты
    # состояния присваиваются здесь — до этого маршруты отвечают 503.
    disk = build_disk_part(
        client=client,
        engine=engine,
        health=diagnostics.service,
        data_dir=state.config.data_dir,
        app_version=state.version,
        scrubber=state.scrubber,
        demo=state.demo,
        publish=bridge.publish,
    )
    state.disk_care = disk.care
    state.log_level_control = disk.log_level
    state.archive_service = disk.archive
    # --- пакет 3.6: выход, обновление, сброс (T-3.6.5, T-3.6.8, T-3.6.6) ---
    # Служба обслуживания `sbx`: маршруты `/system/{logout,update,reset}`.
    # До присвоения `state.maintenance` они отвечают 503 (`system.no_sbx`).
    maintenance = build_maintenance_part(
        client=client,
        engine=engine,
        health=diagnostics.service,
        settings=state.settings,
        daemon=daemon,
        capabilities=capabilities,
        publish=bridge.publish,
        login_reset=login.service.reset_state,
        demo=state.demo,
    )
    state.maintenance = maintenance.service

    # Часть «Песочницы»: чтение списка, карточки и портов, действия и порты (пакет 2.5).
    sandboxes = build_sandboxes_part(client, engine=engine, settings=state.settings)
    # Ресурсы машины и сумма по работающим песочницам (T-3.14.13, FR-REG-13):
    # маршрут `/system/resources`; машина читается всегда, занятость — из sbx ls.
    state.system_resources = ResourcesService(client=client)

    # Часть «Переменные окружения» (пакет 2.7): переменные образа и песочницы.
    environment = build_environment_part(client, library=library)

    # Часть «Ключи» (пакет 2.7; пакет 3.8): список, запись и удаление
    # пользовательских ключей, источники и импорт, сервисные ключи и OAuth.
    # Проверка ключа (T-3.8.1) и обнаружение ключей в окружении (T-3.8.4)
    # читают провайдеров текущей библиотеки.
    secrets = build_secrets_part(client, engine=engine, library=library)

    # Часть «Навыки агентов» (T-3.7.1): список, добавление, импорт, обновление, удаление.
    skills = build_skills_part(client, engine=engine)

    # Часть «MCP-серверы» (T-3.7.6, T-3.7.7, FR-MCP-01…06): список, регистрация,
    # авторизация OAuth, подключение к песочнице, удаление, карточка.
    mcp = build_mcp_part(client, engine=engine)

    # Часть «Псевдотерминал» (пакет 3.3, FR-SBX-08): сеансы терминала песочницы
    # по идентификатору, вывод по WebSocket; на остановке сеансы закрываются.
    pty = build_pty_part(client, publish=bridge.publish)

    # Часть «Тома» (пакет 3.7, FR-VOL-01…03): список, карточка и удаление.
    volumes = build_volumes_part(client, engine=engine)

    # Часть «Сеть» (T-2.6): правила песочницы, журнал отсечённых, хосты образа.
    # Служба входящих разрешений (T-3.2.1) — источник «Доктора» и опроса
    # `approval.updated`: тот же список, что читают маршруты.
    network = build_network_part(
        client=client,
        engine=engine,
        library=library,
        settings=state.settings,
        health=diagnostics.service,
    )
    late_approvals.source = network.approvals.list if client is not None else None

    # Опросы по подписке (NFR-PERF-06): песочницы — клиент напрямую, входящие
    # разрешения — через службу сети; опрос начинается после старта ядра.
    if client is not None:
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
                _ApprovalsFeed(bridge, network.approvals.list).fetch,
            ),
        ]

    # Часть «Каталог»: статический каталог агентов и инструментов движка.
    catalog = build_catalog_part()

    # Часть «Провайдеры» (T-2.7.11/13): список, активный провайдер, переключение.
    # Собирается до мастера: шагу «Ключ модели» нужен список провайдеров (FR-ONB-09).
    providers = build_providers_part(engine=engine, client=client, library=library, demo=state.demo)

    # Часть «Мастер первого запуска» (FR-ONB-01..11): состояние, живые факты
    # шагов из кеша «Доктора», операции политики и телеметрии.
    onboarding = build_onboarding_part(
        settings=state.settings,
        health=diagnostics.service,
        library=library,
        client=client,
        engine=engine,
        profiles=profiles.service,
        providers=providers.service,
        data_dir=state.config.data_dir,
    )

    # Часть «Конвейер сборки образа» (T-2.3.3): операция image.build, отчёт, предпроверка.
    pipeline = build_pipeline_part(
        state,
        engine=engine,
        render=render,
        client=client,
    )

    # Часть «Хранилища образов» (T-3.1.1, T-3.1.2): список, документ, ключи
    # реестра и удаление. В демо-режиме клиента sbx и хранилища ОС нет: запись
    # без ключа и удаление работают, к реальному keyring обращений нет.
    # Сборщик buildx и каталог кита — для публикации кита v3 (T-3.1.10).
    publications = PublicationStore(state.config.data_dir)
    launches = LaunchRecordStore(state.config.data_dir)
    stores = build_stores_part(
        library,
        engine=engine,
        data_dir=state.config.data_dir,
        publications=publications,
        launches=launches,
        credentials=os_credentials,
        secrets_provider=(lambda: None) if state.demo else (lambda: client),
        client_provider=(lambda: None) if state.demo else (lambda: client),
        scrubber=state.scrubber,
        demo=state.demo,
        kit_dir=render.kit_dir,
        builder=pipeline.service.builder,
        publish=bridge.publish,
    )

    # Часть «Шаблоны и тары» (T-2.3.6..10): списки, удаление, экспорт, импорт.
    # Публикация кита v3 (`dist.push`) — через операции хранилищ.
    dist = build_distribution_part(
        state,
        engine=engine,
        client=client,
        library=library,
        kit_dir=render.kit_dir,
        publish_kit=(
            stores.operations.submit_publish_kit if stores.operations is not None else None
        ),
    )

    # Часть «Действия с образом» (T-3.9.2…5): состояние, дублирование, переименование, удаление.
    image_actions = build_image_actions_part(
        state,
        library=library,
        render=render,
        pipeline=pipeline.service,
        distribution=dist.service,
    )

    # Часть «Оповещения обзора» (T-3.6.13, FR-DASH-04): состояние образов, профили,
    # ключи провайдеров, сертификаты, сборочные песочницы — одним маршрутом.
    alerts = build_alerts_part(
        data_dir=state.config.data_dir,
        library=library,
        client=client,
        divergence=image_actions.actions.divergence,
        provider_views=providers.service.views,
        engine=engine,
        busy=sandbox_ops_busy,
    )

    # Часть «Запуск профиля» (пакет 2.4): операция profile.launch. В демо-режиме
    # реестровых хранилищ нет: порт поиска выпуска не передаётся (T-3.1.9).
    registry_releases = (
        None
        if state.demo
        else DefaultRegistryReleaseResolver(
            publications=publications,
            launches=launches,
            credentials=os_credentials,
            scrubber=state.scrubber,
        )
    )
    launch = build_launch_part(
        state,
        profiles=profiles.service,
        engine=engine,
        client=client,
        library=library,
        registry_releases=registry_releases,
        passports=stores.passports,
        settings=state.settings,
    )

    # --- пакет 3.6: настройки sbx ---
    # Часть «Настройки `sbx`» (T-3.6.9…11, FR-SET-01…05): таблица, операции
    # settings.apply/settings.unset, проба пути к реестру. Маршруты подключены
    # заранее (заглушки) — служба присваивается состоянию.
    sbx_settings = build_sbx_settings_part(
        client=client,
        engine=engine,
        health=diagnostics.service,
        demo=state.demo,
    )
    state.sbx_settings = sbx_settings.service

    # Часть «Профиль компании» (T-3.14.16): чтение артефакта из хранилища,
    # предпросмотр и операция `company.apply`.
    company = build_company_part(
        library=library,
        settings=state.settings,
        engine=engine,
        client=client,
        sbx_settings=sbx_settings.service,
        health=diagnostics.service,
        credentials=os_credentials,
        scrubber=state.scrubber,
        demo=state.demo,
    )

    # Повтор операции: каждый повторщик вызывает тот же метод службы (FR-OPS-05).
    repeats = _build_repeat_registry(
        render=render,
        pipeline=pipeline.service,
        distribution=dist.service,
        sandboxes=sandboxes.service,
        launch=launch.service,
        certificates=certificates.service,
    )
    # Смена настроек журнала применяется сразу: уровень, сроки хранения и число операций.
    listen_logging_settings(
        state.settings,
        log_file=AppPaths.for_data_dir(state.config.data_dir).app_log_file,
        scrubber=state.scrubber,
        history=history,
        engine=engine,
    )
    # Обход прокси для запросов приложения (`proxyBypass`, T-3.14.17):
    # применяется при старте и на каждое успешное обновление настроек.
    listen_proxy_bypass(state.settings)

    prune_task: asyncio.Task[None] | None = None
    orphan_task: asyncio.Task[None] | None = None
    daemon_task: asyncio.Task[None] | None = None

    async def discover_sbx() -> None:
        """Выявление возможностей — вне цикла событий, с таймаутом (10.5.4).

        Только отсутствующий или незапускающийся `sbx` означает ограниченный
        режим без него (`sbx.not_found`, FR-GEN-10). Затянувшееся выявление и
        прочие сбои — `sbx` есть, но версии не подтверждены (`sbx.version_unverified`).
        """
        if capabilities is None:
            return  # клиента нет (демо без записей): sbx: null без предупреждения
        discovery = asyncio.ensure_future(asyncio.to_thread(capabilities.discover))
        try:
            snapshot = await asyncio.wait_for(asyncio.shield(discovery), CAPABILITIES_TIMEOUT_SEC)
        except TimeoutError:
            _logger.warning("sbx discovery did not finish in %.1f s", CAPABILITIES_TIMEOUT_SEC)
            status.fail("sbx.version_unverified")
            # Поток выявления не отменить: поздний результат всё равно применяется.
            _apply_late_discovery(discovery, status)
        except SbxError as error:
            _logger.warning("sbx discovery failed: %s", error.body.code)
            status.fail(
                "sbx.not_found"
                if error.body.code == "sbx.start_failed"
                else "sbx.version_unverified"
            )
        except OSError as error:
            # Подменные клиенты поднимают OSError напрямую — как отсутствие `sbx`.
            _logger.warning("sbx discovery failed: %s: %s", type(error).__name__, error)
            status.fail("sbx.not_found")
        except Exception as error:  # сломан, несовместим — ядро продолжает
            _logger.warning("sbx discovery failed: %s: %s", type(error).__name__, error)
            status.fail("sbx.version_unverified")
        else:
            status.apply(snapshot)

    async def startup() -> None:
        """До строки готовности: демо-библиотека, восстановление, история, `sbx`, опрос."""
        nonlocal prune_task, orphan_task, daemon_task
        bridge.attach(asyncio.get_running_loop())
        await login.startup()
        await pty.startup()
        if state.demo:
            # Копия демо-библиотеки и регистрация — до слежения за файлами (10.12).
            await asyncio.to_thread(_ensure_demo_library, state)
            # В демо мастер не открывается сам: пустое состояние — завершённое.
            await asyncio.to_thread(_ensure_demo_onboarding, state)
        # Режим сотрудника (FR-ONB-12): стартовая библиотека создаётся сама до
        # первого обращения к ней; ошибка не валит старт (10.83).
        await asyncio.to_thread(onboarding.service.ensure_employee_library)
        # Восстановление операций — синхронно и быстро (файл истории), до готовности.
        engine.restore()
        await history.start()  # очистка журналов уводится в поток самой историей
        prune_task = asyncio.get_running_loop().create_task(_prune_loop(engine, history))
        await asyncio.to_thread(library.start_watching)
        await discover_sbx()
        # Сборочные песочницы операций сборки, прерванных перезапуском, убираются
        # в фоне: на старт не влияют, а в sbx не остаются (10.6.6).
        orphan_task = asyncio.get_running_loop().create_task(
            _remove_orphan_build_sandboxes(engine, pipeline.service)
        )
        await diagnostics.start()
        # Автозапуск демона (FR-DIA-07): фоновая задача — проверка состояния и
        # одна операция запуска; старт сервера её не ждёт.
        daemon_task = asyncio.get_running_loop().create_task(daemon.autostart_once())
        for poller in pollers:
            poller.start()

    async def shutdown() -> None:
        """После закрытия сокета: вход, «Доктор», опрос, суточная задача, история, слежение."""
        await login.shutdown()
        await pty.shutdown()
        await diagnostics.stop()
        for poller in pollers:
            await poller.stop()
        if daemon_task is not None:
            await _finish_task(daemon_task)
        if orphan_task is not None:
            await _finish_task(orphan_task)
        if prune_task is not None:
            await _finish_task(prune_task)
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
        repeats=repeats,
        library_service=library,
        render=render,
        sbx_provider=status,
        daemon_control=daemon,
        routers=_versioned_routers(
            engine,
            hub,
            library,
            render,
            repeats,
            diagnostics.router,
            login.router,
            catalog.router,
            sandboxes.router,
            certificates.router,
            environment.router,
            secrets.router,
            skills.router,
            mcp.router,
            volumes.router,
            network.router,
            onboarding.router,
            pipeline.router,
            dist.router,
            profiles.router,
            launch.router,
            providers.router,
            stores.router,
            image_actions.router,
            image_actions.actions,
            alerts.router,
            extra=(
                # --- пакет 3.6: место, скорость, журнал, архив ---
                disk.router,
                sbx_settings_router,
                registry_router,
                maintenance_router,
                # --- пакет 3.3: встроенный терминал ---
                pty.router,
                # --- пакет 3.14: профиль компании ---
                company.router,
            ),
        ),
        startup=startup,
        shutdown=shutdown,
    )


async def _finish_task(task: asyncio.Task[None]) -> None:
    """Останавливает фоновую задачу; её собственный сбой не мешает остановке служб."""
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError, Exception):
        await task


def _apply_late_discovery(discovery: asyncio.Future[CapabilitySnapshot], status: SbxStatus) -> None:
    """Поздний результат выявления (после таймаута готовности) применяется к статусу.

    Без этого ядро до перезапуска показывало бы «версии не подтверждены», хотя
    выявление успешно закончилось на несколько секунд позже (10.5.4).
    """

    async def apply() -> None:
        try:
            snapshot = await discovery
        except asyncio.CancelledError:
            raise
        except Exception as error:
            _logger.warning("late sbx discovery failed: %s", type(error).__name__)
            return
        _logger.info("late sbx discovery finished; status updated")
        status.apply(snapshot)

    asyncio.get_running_loop().create_task(apply())


async def _remove_orphan_build_sandboxes(engine: OperationEngine, service: PipelineService) -> None:
    """После старта, в фоне: сборочные песочницы операций сборки, прерванных перезапуском.

    Жёсткое завершение ядра на шаге сборки оставляет песочницу в `sbx` — обработчик
    не успевает её убрать (ручная матрица выпуска, строка 13). Сбой записывается в
    журнал и не мешает остальным службам.
    """
    try:
        interrupted = engine.list(limit=_ORPHAN_SCAN_LIMIT, status=OperationStatus.INTERRUPTED)
        await asyncio.to_thread(service.remove_orphan_build_sandboxes, interrupted)
    except Exception:
        _logger.exception("removing build sandboxes of interrupted operations failed")


#: Сколько прерванных операций просматривать в поисках оставленных сборочных песочниц.
_ORPHAN_SCAN_LIMIT = 500


async def _prune_loop(engine: OperationEngine, history: OperationHistory) -> None:
    """Суточная уборка архива операций — рядом с очисткой файлов истории (5.5).

    Сбой одного прохода записывается в журнал и не останавливает уборку:
    упавшая задача всплыла бы при остановке ядра и помешала бы остановить
    остальные службы.
    """
    while True:
        await asyncio.sleep(DEFAULT_CLEANUP_INTERVAL)
        try:
            removed = engine.prune_archived(history.retention_cutoff())
        except Exception:
            _logger.exception("pruning archived operations failed")
            continue
        if removed:
            _logger.info("pruned %d archived operations older than retention", removed)


def _ensure_demo_library(state: AppState) -> None:
    """Копия демо-библиотеки и регистрация в настройках; сбой не валит старт (10.12).

    Данных демо нет при некорректной упаковке (замороженная сборка без `datas`):
    ядро продолжает без библиотеки — ошибку видно в журнале приложения.
    """
    try:
        ensure_demo_library(state.settings, state.config.data_dir)
    except Exception:
        _logger.exception("demo library setup failed")


def _ensure_demo_onboarding(state: AppState) -> None:
    """Демо: пустое состояние мастера помечается завершённым; сбой не валит старт."""
    try:
        mark_demo_completed(state.settings)
    except Exception:
        _logger.exception("demo onboarding state setup failed")


def _asset_fetcher(state: AppState, network_ports: bool | None) -> AssetFetcher | None:
    """Порт загрузки ассетов: имитация в демо, ничего без сети, HTTP иначе (10.12)."""
    if state.demo:
        return DemoAssetFetcher()
    if network_ports is False:
        return None
    return HttpAssetFetcher(scrubber=state.scrubber)


def _metadata_fetcher(state: AppState, network_ports: bool | None) -> MetadataFetcher | None:
    """Порт живых метаданных выпусков: в демо сети нет, закреплённые выпуски —
    из каталога; без сети и иначе — стандартный HTTP-порт или ничего."""
    if state.demo or network_ports is False:
        return None
    return HttpMetadataFetcher(scrubber=state.scrubber)


def _make_capabilities(
    data_dir: Path, client: SbxApi, runner: ProcessRunner | None
) -> Capabilities:
    """Выявление возможностей: с пробами справки и кешем для настоящего клиента."""
    if runner is not None and isinstance(client, SbxClient):
        probe = make_help_probe(runner, client.prefix())
        return Capabilities(client=client, probe=probe, cache_dir=data_dir)
    # Подменный клиент (тесты): пробы справки и кеш не нужны.
    return Capabilities(client=client)


def _param_text(params: Params, key: str) -> str:
    value = params.get(key)
    return value if isinstance(value, str) else ""


def _param_bool(params: Params, key: str) -> bool:
    return params.get(key) is True


def _param_text_list(params: Params, key: str) -> list[str]:
    value = params.get(key)
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, str)]


def _param_text_map(params: Params, key: str) -> dict[str, str]:
    value = params.get(key)
    if not isinstance(value, dict):
        return {}
    return {name: item for name, item in value.items() if isinstance(item, str)}


def _build_repeat_registry(
    *,
    render: RenderGateway,
    pipeline: PipelineService,
    distribution: DistributionService,
    sandboxes: SandboxService,
    launch: LaunchService,
    certificates: CertificateService,
) -> RepeatRegistry:
    """Реестр повторов типов из перечня T-3.10.4 (FR-OPS-05).

    Повторщик читает сохранённые параметры операции и подаёт новую операцию
    тем же методом службы с теми же аргументами; типы без параметров в реестр
    не входят и не повторяются.
    """
    registry = RepeatRegistry()

    async def repeat_render(params: Params) -> Operation:
        return await render.submit_render(_param_text(params, "name"))

    async def repeat_validate(params: Params) -> Operation:
        return await render.submit_validate(_param_text(params, "name"))

    async def repeat_build(params: Params) -> Operation:
        template = params.get("template")
        return await pipeline.submit_build(
            _param_text(params, "name"),
            template=template if isinstance(template, bool) else True,
            tool_overrides=_param_text_map(params, "tool_overrides"),
        )

    def repeat_export(params: Params) -> Operation:
        return distribution.submit_export(_param_text(params, "name"))

    def repeat_load(params: Params) -> Operation:
        return distribution.submit_import(_param_text(params, "path"))

    def repeat_template_remove(params: Params) -> Operation:
        return distribution.submit_remove(_param_text(params, "reference"))

    def repeat_copy(params: Params) -> Operation:
        return distribution.submit_copy(
            _param_text(params, "name"),
            _param_text(params, "destination"),
            confirmed=_param_bool(params, "confirmed"),
        )

    def repeat_publish(params: Params) -> Operation:
        # Повтор публикации не повторяет замену релиза: при существующем теге
        # получится release.tag_exists; замена — только явной формой с подтверждением.
        return distribution.submit_publish(
            names=_param_text_list(params, "names"),
            repository=_param_text(params, "repository"),
            tag=_param_text(params, "tag"),
            title=_param_text(params, "title"),
            notes=_param_text(params, "notes"),
            replace=False,
            confirmed_tag=None,
        )

    def repeat_start(params: Params) -> Operation:
        return sandboxes.submit_start(_param_text(params, "name"))

    def repeat_stop(params: Params) -> Operation:
        return sandboxes.submit_stop(
            _param_text(params, "name"), restart=_param_bool(params, "restart")
        )

    def repeat_sandbox_remove(params: Params) -> Operation:
        name = _param_text(params, "name")
        # Подтверждение имени реестр уже проверил; службе оно передаётся тем же именем.
        return sandboxes.submit_remove(name, confirm_name=name, force=_param_bool(params, "force"))

    def repeat_launch(params: Params) -> Operation:
        return launch.submit(_param_text(params, "profile_id"))

    def repeat_tls_check(params: Params) -> Operation:
        return certificates.submit_tls_check(
            _param_text(params, "sandbox"), _param_text(params, "provider_name")
        )

    async def repeat_library_check(params: Params) -> Operation:
        del params
        return await render.submit_library_check()

    registry.register("image.render", repeat_render)
    registry.register("image.validate", repeat_validate)
    registry.register("image.build", repeat_build)
    registry.register("image.export", repeat_export)
    registry.register("template.load", repeat_load)
    registry.register("template.remove", repeat_template_remove)
    registry.register("dist.copy", repeat_copy)
    registry.register("dist.publish", repeat_publish)
    # Создание песочницы не повторяется: переменные окружения могут содержать секреты,
    # а параметры повтора хранятся в истории в открытом виде.
    registry.register("sandbox.start", repeat_start)
    registry.register("sandbox.stop", repeat_stop)
    registry.register("sandbox.remove", repeat_sandbox_remove)
    registry.register("profile.launch", repeat_launch)
    registry.register("cert.tls_check", repeat_tls_check)
    registry.register("library.check", repeat_library_check)
    return registry


def _versioned_routers(
    engine: OperationEngine,
    hub: EventsHub,
    library: LibraryService,
    render: RenderGateway,
    repeats: RepeatRegistry,
    diagnostics: APIRouter,
    login_router: APIRouter,
    catalog: APIRouter,
    sandboxes: APIRouter,
    certificates: APIRouter,
    environment: APIRouter,
    secrets: APIRouter,
    skills: APIRouter,
    mcp: APIRouter,
    volumes: APIRouter,
    network: APIRouter,
    onboarding: APIRouter,
    pipeline: APIRouter,
    dist: APIRouter,
    profiles: APIRouter,
    launch: APIRouter,
    providers: APIRouter,
    stores: APIRouter,
    image_actions_router: APIRouter,
    image_actions: ImageActions,
    alerts: APIRouter,
    *,
    extra: tuple[APIRouter, ...] = (),
) -> list[APIRouter]:
    """Маршруты `/api/v1`: операции, события, библиотека, сеть, образы, рендер,
    вход, диагностика, каталог, мастер первого запуска, конвейер сборки, тары,
    профили, запуск профиля, провайдеры, хранилища образов и оповещения обзора.

    Сборщики дают роутеры без префикса; версию добавляет здесь же общий роутер.
    Проверка библиотеки как операция — единая, службы рендера
    (`RenderService.submit_library_check`), своей подачи в композиции нет.
    """
    versioned = APIRouter()
    versioned.include_router(
        build_operation_router(engine, engine.logs, repeats), prefix=API_VERSION_PREFIX
    )
    versioned.include_router(build_events_router(hub), prefix=API_VERSION_PREFIX)
    versioned.include_router(
        build_library_router(library, render.submit_library_check), prefix=API_VERSION_PREFIX
    )
    versioned.include_router(build_network_router(library), prefix=API_VERSION_PREFIX)
    # Состояние образов — раньше `/images/{image_id}`, иначе `states` попадёт в параметр.
    versioned.include_router(image_actions_router, prefix=API_VERSION_PREFIX)
    versioned.include_router(build_images_router(library, image_actions), prefix=API_VERSION_PREFIX)
    # Гейтвей привязывает службу рендера к текущей библиотеке и повторяет
    # поверхность `RenderOperations` — её же реализует сама служба рендера.
    versioned.include_router(build_render_router(render), prefix=API_VERSION_PREFIX)
    # Часть «Доктор»: состояние окружения, отчёт diagnose, журнал демона.
    versioned.include_router(diagnostics, prefix=API_VERSION_PREFIX)
    versioned.include_router(sandboxes, prefix=API_VERSION_PREFIX)
    versioned.include_router(certificates, prefix=API_VERSION_PREFIX)
    versioned.include_router(environment, prefix=API_VERSION_PREFIX)
    versioned.include_router(secrets, prefix=API_VERSION_PREFIX)
    versioned.include_router(skills, prefix=API_VERSION_PREFIX)
    versioned.include_router(mcp, prefix=API_VERSION_PREFIX)
    # Часть «Тома»: список, карточка и удаление постоянных томов.
    versioned.include_router(volumes, prefix=API_VERSION_PREFIX)
    versioned.include_router(network, prefix=API_VERSION_PREFIX)
    versioned.include_router(login_router, prefix=API_VERSION_PREFIX)

    # Часть «Каталог»: агенты и инструменты движка для мастера и редактора.
    versioned.include_router(catalog, prefix=API_VERSION_PREFIX)
    # Часть «Мастер первого запуска»: состояние шагов, живые факты, операции.
    versioned.include_router(onboarding, prefix=API_VERSION_PREFIX)
    # Часть «Конвейер сборки образа»: сборка, отчёт, предпроверка.
    versioned.include_router(pipeline, prefix=API_VERSION_PREFIX)
    # Часть «Шаблоны и тары»: списки, удаление, экспорт, импорт.
    versioned.include_router(dist, prefix=API_VERSION_PREFIX)
    # Часть «Профили запуска»: список, карточка, правка, пароль сервера.
    versioned.include_router(profiles, prefix=API_VERSION_PREFIX)
    # Часть «Запуск профиля»: операция profile.launch.
    versioned.include_router(launch, prefix=API_VERSION_PREFIX)
    # Часть «Провайдеры»: список, активный провайдер песочницы, переключение.
    versioned.include_router(providers, prefix=API_VERSION_PREFIX)
    # Часть «Хранилища образов»: список, документ, создание/правка и удаление.
    versioned.include_router(stores, prefix=API_VERSION_PREFIX)
    # Часть «Оповещения обзора»: сводка для блока «Требует внимания».
    versioned.include_router(alerts, prefix=API_VERSION_PREFIX)
    # Пакет 3.6 (T-3.6.2…T-3.6.11): место и скорость записи, уровень журнала демона,
    # диагностический архив, настройки `sbx`, проверка пути к реестру, выход,
    # обновление и сброс. Роутеры — с префиксом без версии, как сборщики выше.
    for router in extra:
        versioned.include_router(router, prefix=API_VERSION_PREFIX)
    return [versioned]
