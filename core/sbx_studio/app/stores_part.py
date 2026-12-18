"""Сборка части «Хранилища образов»: служба и роутер (T-3.1.1, FR-REG-01).

Корень композиции вызывает ``build_stores_part(library)`` и подключает роутер
с префиксом версии. Служба работает от библиотеки: клиент ``sbx`` и
учётные данные ей не нужны, поэтому маршруты доступны и в демо-режиме.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.stores import build_stores_router
from sbx_studio.library.models import Store
from sbx_studio.library.service import LibraryService
from sbx_studio.registry.stores import StoreService


@dataclass
class StoresPart:
    """Часть «Хранилища образов»: служба и роутер для корня композиции."""

    service: StoreService
    router: APIRouter


def build_stores_part(
    library: LibraryService,
    *,
    credential_present: Callable[[Store], bool] | None = None,
) -> StoresPart:
    """Собирает службу хранилищ и роутер поверх библиотеки."""
    service = StoreService(library, credential_present=credential_present)
    return StoresPart(service=service, router=build_stores_router(service))


__all__ = ["StoresPart", "build_stores_part"]
