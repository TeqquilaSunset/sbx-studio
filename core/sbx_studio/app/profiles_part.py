"""Часть композиции «Профили запуска» (T-2.4): служба и роутер.

Собирает `ProfileStore`, `ProfileService` и маршруты профилей; общий клиент
`sbx` передан готовым (в демо-режиме — `FakeSbx`), хранилище учётных данных —
настоящий `KeyringCredentialStore` (в тестах подставляется подделка).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.profiles import build_profiles_router
from sbx_studio.app.state import AppState
from sbx_studio.library.service import LibraryService
from sbx_studio.platform.credentials import CredentialStore, KeyringCredentialStore
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shell.shortcuts import ShortcutService


@dataclass
class ProfilesPart:
    """Служба профилей и её маршруты для корня композиции."""

    service: ProfileService
    router: APIRouter


def build_profiles_part(
    state: AppState,
    *,
    client: SbxApi | None,
    library: LibraryService | None = None,
    credentials: CredentialStore | None = None,
    shortcuts: Callable[[ProfileService], ShortcutService] | None = None,
) -> ProfilesPart:
    """Собирает службу профилей и роутер поверх общего клиента `sbx`.

    `credentials` — точка подмены для тестов; по умолчанию настоящее хранилище ОС.
    `library` нужна экспорту в `sbxenv.yaml` и проверке образа при импорте.
    `shortcuts` — сборка службы ярлыков из готовой службы профилей (делает
    корень композиции: ей нужны `state.config` и `ProfileService`).
    """
    service = ProfileService(
        store=ProfileStore(state.config.data_dir),
        settings=state.settings,
        client=client,
        credentials=(credentials if credentials is not None else KeyringCredentialStore()),
        library=library,
    )
    shortcut_service = shortcuts(service) if shortcuts is not None else None
    return ProfilesPart(service=service, router=build_profiles_router(service, shortcut_service))


__all__ = ["ProfilesPart", "build_profiles_part"]
