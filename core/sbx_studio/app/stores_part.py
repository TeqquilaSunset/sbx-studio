"""Сборка части «Хранилища образов»: служба и роутер (T-3.1.1, T-3.1.2).

Корень композиции вызывает ``build_stores_part(library, ...)`` и подключает
роутер с префиксом версии. Служба работает от библиотеки и без ``sbx``:
учётные данные подключаются необязательными портами — хранилище ОС, провайдер
клиента ``sbx`` и фильтр сокрытия. В демо-режиме клиента нет (провайдер
возвращает ``None``), в настоящем — корень композиции передаёт настоящее
хранилище ОС и клиента ``sbx``.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.stores import build_stores_router
from sbx_studio.library.models import Store
from sbx_studio.library.service import LibraryService
from sbx_studio.platform.credentials import CredentialStore, KeyringCredentialStore
from sbx_studio.registry.stores import StoreService
from sbx_studio.sbx.commands.secrets import SecretsApi
from sbx_studio.shared.scrubber import SecretScrubber


@dataclass
class StoresPart:
    """Часть «Хранилища образов»: служба и роутер для корня композиции."""

    service: StoreService
    router: APIRouter


def build_stores_part(
    library: LibraryService,
    *,
    credential_present: Callable[[Store], bool | None] | None = None,
    credentials: CredentialStore | None = None,
    secrets_provider: Callable[[], SecretsApi | None] | None = None,
    scrubber: SecretScrubber | None = None,
) -> StoresPart:
    """Собирает службу хранилищ и роутер поверх библиотеки.

    ``credentials`` — точка подмены для тестов; по умолчанию настоящее
    хранилище учётных данных ОС (демо-режим передаёт заглушку без обращения к
    keyring). ``secrets_provider`` возвращает клиент ``sbx`` или ``None`` (демо,
    работа без ``sbx``). ``scrubber`` скрывает значение ключа в журналах и
    ошибках, пока идёт запрос.
    """
    service = StoreService(
        library,
        credential_present=credential_present,
        credentials=(credentials if credentials is not None else KeyringCredentialStore()),
        secrets_provider=secrets_provider,
        scrubber=scrubber,
    )
    return StoresPart(service=service, router=build_stores_router(service))


__all__ = ["StoresPart", "build_stores_part"]
