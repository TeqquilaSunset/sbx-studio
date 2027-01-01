"""Сборка части «Доктор»: служба здоровья, роутер, слежение за журналом демона.

Корень композиции вызывает ``build_diagnostics_part`` и подключает роутер,
старт и остановку слежения. Бизнес-логики здесь нет: служба и провайдеры —
в пакете ``diagnostics``, маршруты — в ``api``. Сборка решает, какие
необязательные порты включать: сетевая проба реестра отключается в
демо-режиме (NFR-PKG-05) и герметичных окружениях, слежение за журналом
живёт только при настоящем клиенте ``sbx``.
"""

from __future__ import annotations

import logging
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from pathlib import Path

import httpx
from fastapi import APIRouter

from sbx_studio.api.diagnostics import build_diagnostics_router
from sbx_studio.certificates.service import CertificateService
from sbx_studio.diagnostics.daemon_logs import DaemonLogWatcher
from sbx_studio.diagnostics.health import (
    REGISTRY_URL,
    HealthDeps,
    HealthService,
    ProfilePorts,
    RegistryOutcome,
    SandboxCertificatesState,
    StoreHealth,
)
from sbx_studio.diagnostics.ports import BuilderStatusProvider
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.platform.http import create_client
from sbx_studio.platform.virtualization import hypervisor_present
from sbx_studio.profiles.service import ProfileService
from sbx_studio.registry.stores import StoreSummary
from sbx_studio.sbx.capabilities import Capabilities
from sbx_studio.sbx.client import SbxApi, SbxClient
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Params
from sbx_studio.store.settings import SettingsStore

_logger = logging.getLogger("sbx_studio.diagnostics.part")

# Таймауты пробы реестра: проверка должна быть заметно быстрее вычисления отчёта.
PROBE_CONNECT_SEC = 5.0
PROBE_READ_SEC = 10.0


@dataclass
class DiagnosticsPart:
    """Часть «Доктор»: роутер подключает каркас, start/stop — жизненный цикл."""

    service: HealthService
    router: APIRouter
    watcher: DaemonLogWatcher | None = None

    async def start(self) -> None:
        if self.watcher is not None:
            self.watcher.start()

    async def stop(self) -> None:
        if self.watcher is not None:
            await self.watcher.stop()


def store_health(summaries: Iterable[StoreSummary]) -> list[StoreHealth]:
    """Сводки хранилищ → строки для проверки ``stores`` «Доктора»."""
    return [
        StoreHealth(
            id=summary.id,
            title=summary.title,
            requires_credentials=summary.auth.method == "credentials",
            credential_present=summary.credential_present,
        )
        for summary in summaries
    ]


def profile_port_plans(service: ProfileService) -> list[ProfilePorts]:
    """Порты профилей для проверки ``profile-ports`` «Доктора» (T-3.14.19)."""
    return [
        ProfilePorts(profile=plan.profile, sandbox=plan.sandbox, ports=plan.ports)
        for plan in service.port_plans()
    ]


class _ProfileServerPasswords:
    """Порт проверки ``server-password`` «Доктора» поверх службы профилей."""

    def __init__(self, service: ProfileService) -> None:
        self._service = service

    def stored(self, sandbox: str) -> bool | None:
        return self._service.password_stored_for(sandbox)

    def profile_for(self, sandbox: str) -> str | None:
        return self._service.profile_id_for_sandbox(sandbox)


def sandbox_certificate_states(service: CertificateService) -> list[SandboxCertificatesState]:
    """Сертификаты образов работающих песочниц для проверки ``sandbox-certificates``."""
    return [
        SandboxCertificatesState(
            sandbox=item.sandbox,
            required=item.required,
            installed=item.installed,
        )
        for item in service.running_sandbox_certificate_states()
    ]


def build_diagnostics_part(
    *,
    client: SbxApi | None,
    client_path: str | None,
    capabilities: Capabilities | None,
    library: LibraryService,
    data_dir: Path,
    demo: bool,
    bus: EventBus,
    publish: Callable[[str, Params], object],
    builder: BuilderStatusProvider | None = None,
    approvals: Callable[[], list[object]] | None = None,
    network: bool | None = None,
    sandboxes_busy: Callable[[], bool] | None = None,
    stores: Callable[[], list[StoreHealth]] | None = None,
    settings: SettingsStore | None = None,
    profiles: ProfileService | None = None,
    certificates: CertificateService | None = None,
    scrubber: SecretScrubber | None = None,
) -> DiagnosticsPart:
    """Собирает службу здоровья, роутер и слежение за журналом демона.

    ``network=None`` — авто: сеть есть везде, кроме демо-режима; слежение за
    журналом ставится только при настоящем клиенте — подделка живого потока
    не ведёт (10.12). ``builder`` — порт состояния сборщика; реализация
    приходит другим слайсом, без него строка ``builder`` остаётся ``unknown``.
    ``sandboxes_busy`` — порт активных операций, создающих песочницы приложения:
    пока он истинен, их имена не считаются остатками в «Докторе».
    ``profiles`` и ``certificates`` — службы для трёх проверок «Доктора»
    (порты профилей, пароль сервера агента, сертификаты в песочницах);
    без них эти строки остаются ``skipped``.
    """
    with_network = not demo if network is None else network
    deps = HealthDeps(
        library=library,
        data_dir=data_dir,
        client=client,
        client_path=client_path,
        capabilities=capabilities,
        builder=builder,
        approvals=approvals,
        certificates_dir=_certificates_dir(library),
        registry_probe=probe_registry if with_network else None,
        hypervisor=None if demo else hypervisor_present,
        demo=demo,
        sandboxes_busy=sandboxes_busy,
        stores=stores,
        settings=settings,
        profile_ports=(lambda: profile_port_plans(profiles)) if profiles is not None else None,
        server_passwords=_ProfileServerPasswords(profiles) if profiles is not None else None,
        sandbox_certificates=(
            (lambda: sandbox_certificate_states(certificates)) if certificates is not None else None
        ),
    )
    watcher: DaemonLogWatcher | None = None
    if client is not None and not demo:
        watcher = DaemonLogWatcher(
            client,
            subscriber_count=bus.subscriber_count,
            publish=publish,
            scrubber=scrubber,
        )
    service = HealthService(
        deps,
        # Хвост журнала оконечен счётчиком слежения — события продолжают его номера.
        tail_counter=watcher.align_tail if watcher is not None else None,
        scrubber=scrubber,
    )
    router = build_diagnostics_router(service)
    return DiagnosticsPart(service=service, router=router, watcher=watcher)


async def probe_registry() -> RegistryOutcome:
    """Сетевая проба реестра Docker Hub: норма — ответ 401 (7.5).

    Клиент — платформенный ``platform/http.py``: системный прокси и системное
    хранилище доверия, как у всех собственных запросов ядра.
    """
    timeout = httpx.Timeout(connect=PROBE_CONNECT_SEC, read=PROBE_READ_SEC)
    async with create_client(timeout=timeout) as http:
        try:
            response = await http.get(REGISTRY_URL)
        except httpx.TimeoutException:
            return RegistryOutcome(status="network")
        except httpx.HTTPError as error:
            _logger.warning("registry probe transport error: %s", type(error).__name__)
            return RegistryOutcome(status="network")
    if response.status_code in (200, 401):
        return RegistryOutcome(status="ok", http_status=response.status_code)
    if response.status_code >= 500:
        # 502 и другие 5xx — прокси или канал до реестра (таблица 6.6).
        return RegistryOutcome(status="proxy", http_status=response.status_code)
    return RegistryOutcome(status="unexpected", http_status=response.status_code)


def _certificates_dir(library: LibraryService) -> Callable[[], Path | None]:
    """Каталог сертификатов текущей библиотеки; библиотеки нет — ``None``."""

    def resolve() -> Path | None:
        try:
            return library.current().root / "certs"
        except CodeError:
            return None

    return resolve


def client_path_of(client: SbxApi | None) -> str | None:
    """Как адаптер находит ``sbx``: первый элемент префикса настоящего клиента."""
    if isinstance(client, SbxClient):
        return client.prefix()[0]
    return None


__all__ = ["DiagnosticsPart", "build_diagnostics_part", "client_path_of", "probe_registry"]
