"""Сборка части «Хранилища образов»: служба, операции и роутер (T-3.1.1,
T-3.1.2, T-3.1.7, T-3.1.8).

Корень композиции вызывает ``build_stores_part(library, ...)`` и подключает
роутер с префиксом версии. Служба хранилищ и операции работают от библиотеки:
учётные данные подключаются необязательными портами — хранилище ОС, провайдер
клиента ``sbx`` и фильтр сокрытия; публикации строятся на ``data_dir``
(`<data_dir>/registry/publications.json`). В демо-режиме клиента нет
(провайдер возвращает ``None``), операции и каталог отвечают ``system.demo``,
а настоящий HTTP-клиент и процессы не создаются; в настоящем режиме корень
композиции передаёт настоящее хранилище ОС и клиента ``sbx``.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from fastapi import APIRouter

from sbx_studio.api.stores import build_stores_router
from sbx_studio.library.models import Store
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.pipeline.ports import BuilderPort
from sbx_studio.platform.credentials import CredentialStore, KeyringCredentialStore
from sbx_studio.registry.launches import LaunchRecordStore
from sbx_studio.registry.operations import (
    RegistryOperations,
    StoreClientFactory,
    cleanup_stale_tmp,
)
from sbx_studio.registry.passport import StorePassportService
from sbx_studio.registry.publications import PublicationStore
from sbx_studio.registry.stores import StoreService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.secrets import SecretsApi
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Params


@dataclass
class StoresPart:
    """Часть «Хранилища образов»: служба, операции и роутер для корня композиции."""

    service: StoreService
    operations: RegistryOperations | None
    passports: StorePassportService
    router: APIRouter


def build_stores_part(
    library: LibraryService,
    *,
    engine: OperationEngine | None = None,
    data_dir: Path | None = None,
    publications: PublicationStore | None = None,
    launches: LaunchRecordStore | None = None,
    credential_present: Callable[[Store], bool | None] | None = None,
    credentials: CredentialStore | None = None,
    secrets_provider: Callable[[], SecretsApi | None] | None = None,
    client_provider: Callable[[], SbxApi | None] | None = None,
    scrubber: SecretScrubber | None = None,
    demo: bool = False,
    store_client_factory: StoreClientFactory | None = None,
    kit_dir: Callable[[str], Path] | None = None,
    builder: BuilderPort | None = None,
    publish: Callable[[str, Params], object] | None = None,
) -> StoresPart:
    """Собирает службу хранилищ, операции и роутер поверх библиотеки.

    ``credentials`` — точка подмены для тестов; по умолчанию настоящее
    хранилище учётных данных ОС (демо-режим передаёт заглушку без обращения к
    keyring). ``secrets_provider`` возвращает клиент ``sbx`` или ``None`` (демо,
    работа без ``sbx``) для учётных данных хранилищ; ``client_provider`` — для
    операций и каталога (шаблоны). ``publications`` — состояние публикаций;
    без него создаётся на ``data_dir/registry``. ``scrubber`` скрывает
    значение ключа в журналах и ошибках. ``kit_dir`` и ``builder`` — публикация
    кита v3 в OCI-хранилище (T-3.1.10): каталог кита и сборщик buildx.
    ``publish`` — публикация событий шины (ход чтения каталога, T-3.13.19);
    без него события не публикуются.
    """
    # Старт ядра: остатки импорта и публикации кита, пережившие падение,
    # старше часа убираются; свежие не трогаются, ошибки не мешают запуску.
    resolved_data_dir = data_dir
    if resolved_data_dir is None and publications is not None:
        resolved_data_dir = publications.directory.parent
    if resolved_data_dir is not None:
        cleanup_stale_tmp(resolved_data_dir)
    resolved_publications = publications
    if resolved_publications is None and data_dir is not None:
        resolved_publications = PublicationStore(data_dir)
    service = StoreService(
        library,
        credential_present=credential_present,
        credentials=(credentials if credentials is not None else KeyringCredentialStore()),
        secrets_provider=secrets_provider,
        scrubber=scrubber,
        publications=resolved_publications,
        launches=launches,
    )
    operations: RegistryOperations | None = None
    if engine is not None and resolved_publications is not None:
        operations = RegistryOperations(
            engine,
            library,
            service,
            resolved_publications,
            credentials,
            client_provider=client_provider,
            scrubber=scrubber,
            demo=demo,
            data_dir=data_dir,
            store_client_factory=store_client_factory,
            kit_dir=kit_dir,
            builder=builder,
            publish=publish,
        )
    passports = StorePassportService(
        library,
        credentials=credentials,
        scrubber=scrubber,
        client_factory=store_client_factory,
        launches=launches,
        demo=demo,
    )
    return StoresPart(
        service=service,
        operations=operations,
        passports=passports,
        router=build_stores_router(service, operations, passports),
    )


__all__ = ["StoresPart", "build_stores_part"]
