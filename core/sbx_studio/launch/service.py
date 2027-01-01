"""Служба запуска профиля: подача операции ``profile.launch`` (T-2.4.5..7, 9, 11).

Операция задаётся профилем и выполняется обработчиком ``operations.run_launch``:
проверка папок, образа и шаблона (или импорт тара), создание либо запуск
песочницы, связь рабочей папки, правила сети, пароль сервера до первого
запуска, ожидание сервера, проверка защиты и открытие выбранного клиента.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import cast

import httpx

from sbx_studio.launch.operations import run_launch, run_switch_release
from sbx_studio.library.models import IMAGE_VERSION_PATTERN, Image
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import Operation
from sbx_studio.platform.opener import open_url
from sbx_studio.platform.terminal import TerminalWindow
from sbx_studio.profiles.models import Profile, ProfileRequest
from sbx_studio.profiles.service import ProfileService
from sbx_studio.registry.passport import PreparedRelease, StorePassportService
from sbx_studio.registry.resolution import RegistryReleaseResolver
from sbx_studio.sandboxes.terminal import TerminalSession, client_prefix, open_sandbox_terminal
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized
from sbx_studio.store.settings import SettingsStore


class LaunchService:
    """Профили, клиент ``sbx``, двигатель операций и библиотека образов."""

    def __init__(
        self,
        profiles: ProfileService,
        client: SbxApi | None,
        engine: OperationEngine,
        library: LibraryService,
        opener: Callable[[str], object] = open_url,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        terminal_opener: Callable[[str, TerminalSession], TerminalWindow] | None = None,
        registry_releases: RegistryReleaseResolver | None = None,
        passports: StorePassportService | None = None,
        demo: bool = False,
        settings: SettingsStore | None = None,
    ) -> None:
        self._profiles = profiles
        self._client = client
        self._engine = engine
        self._library = library
        self._opener = opener
        self._transport = transport
        self._terminal_opener = terminal_opener
        self._registry_releases = registry_releases
        self._passports = passports
        self._demo = demo
        self._settings = settings

    @property
    def profiles(self) -> ProfileService:
        return self._profiles

    @property
    def client(self) -> SbxApi | None:
        return self._client

    @property
    def engine(self) -> OperationEngine:
        return self._engine

    @property
    def library(self) -> LibraryService:
        return self._library

    @property
    def opener(self) -> Callable[[str], object]:
        return self._opener

    @property
    def transport(self) -> httpx.AsyncBaseTransport | None:
        """Транспорт HTTP-проверок (точка подмены для тестов)."""
        return self._transport

    @property
    def settings(self) -> SettingsStore | None:
        """Настройки приложения: ресурсы песочниц по умолчанию (T-3.14.13)."""
        return self._settings

    @property
    def registry_releases(self) -> RegistryReleaseResolver | None:
        """Порт поиска выпуска в подключённых OCI-хранилищах (T-3.1.9; в демо — None)."""
        return self._registry_releases

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

    def open_terminal(
        self, name: str, session: TerminalSession, *, cwd: Path | None = None
    ) -> TerminalWindow | None:
        """Открывает окно терминала с сеансом песочницы (FR-PRF-08, FR-CLI-05).

        ``None`` — окно не открывается: настоящего CLI нет (демо-режим — у подделки
        нет ``prefix``). Сбой открытия — ``TerminalError``.
        """
        if self._terminal_opener is not None:
            return self._terminal_opener(name, session)
        prefix = client_prefix(self._client) if self._client is not None else None
        if prefix is None:
            return None
        return open_sandbox_terminal(prefix, name, session, cwd=cwd)

    async def launch_catalog(self, store_id: str, image: str, version: str) -> Operation:
        """Запуск выпуска из каталога одной операцией (T-3.14.6, FR-REG-15).

        Демо-режим — ``system.demo``; без клиента ``sbx`` — ``system.no_sbx``,
        причём обе проверки идут до любых записей в библиотеку и профили.
        Выпуск читается по паспорту без скачивания тара (``prepare_release``):
        недостающая запись образа создаётся по паспорту, существующая не
        перезаписывается, запись о запуске в реестре пишется всегда. Профиль
        ищется по образу и закреплённой версии, затем по образу без версии;
        иначе создаётся профиль с настройками по умолчанию (без папок, клиент
        — как у нового профиля, провайдер — из образа). Операция остаётся
        ``profile.launch``: шаги, отмена и тексты — прежние.
        """
        passports = self._require_passports()
        if passports.demo:
            raise CodeError(
                ErrorBody(
                    code="system.demo",
                    params={"action": "catalog.launch"},
                    technical="catalog launch is unavailable in demo mode",
                )
            )
        self.require_client()
        prepared = await passports.prepare_release(store_id, image, version)
        profile_id = await asyncio.to_thread(self._ensure_catalog_profile, prepared)
        return self.submit(profile_id)

    def _require_passports(self) -> StorePassportService:
        if self._passports is None:
            raise RuntimeError("catalog launch is not configured: passport service is missing")
        return self._passports

    def _ensure_catalog_profile(self, prepared: PreparedRelease) -> str:
        """Профиль для выпуска: тот же образ и версия, иначе образ без версии, иначе новый."""
        profiles = [view.profile for view in self._profiles.views().profiles]
        same_library = [
            profile
            for profile in profiles
            if not profile.library or profile.library == prepared.library
        ]
        for profile in same_library:
            if profile.image == prepared.image and _profile_version(profile) == prepared.version:
                return profile.id
        for profile in same_library:
            if profile.image == prepared.image and _profile_version(profile) == "":
                return profile.id
        provider = self._image_provider(prepared.image)
        title = prepared.passport.title or prepared.image
        return self._create_catalog_profile(profiles, prepared, provider, title)

    def _image_provider(self, name: str) -> str | None:
        """Провайдер образа библиотеки для нового профиля; нечитаемый образ — без провайдера."""
        try:
            document = self._library.current().read_document("image", name, check_changes=False)
        except (CodeError, OSError):
            return None
        return cast(Image, document.model).provider

    def _create_catalog_profile(
        self,
        profiles: Sequence[Profile],
        prepared: PreparedRelease,
        provider: str | None,
        title: str,
    ) -> str:
        """Новый профиль запуска выпуска; id — из имени образа, при занятом — с суффиксом."""
        taken = {profile.id for profile in profiles}
        base = _profile_id_base(prepared.image)
        for index in range(1, 1000):
            candidate = _profile_id_with_suffix(base, index)
            if candidate in taken:
                continue
            request = ProfileRequest(
                id=candidate,
                title=title,
                image=prepared.image,
                image_version=prepared.version,
                provider=provider,
            )
            try:
                self._profiles.create(request)
            except CodeError as error:
                if error.body.code == "profile.already_exists":
                    taken.add(candidate)
                    continue
                raise
            return candidate
        raise CodeError(
            ErrorBody(
                code="profile.already_exists",
                params={"id": base},
                technical=f"cannot pick a free profile id for image {prepared.image}",
            )
        )

    def submit(self, profile_id: str) -> Operation:
        """Подать операцию ``profile.launch`` для профиля."""
        profile = self._profiles.require_profile(profile_id)
        self.require_client()
        name = profile.sandbox.name or profile.image or profile.id
        return self._engine.submit(
            lambda ctx: run_launch(ctx, self, profile.id),
            type="profile.launch",
            title=Localized(
                code="op.profile.launch",
                params={"id": profile.id, "title": profile.title},
            ),
            object=name,
            params={"profile_id": profile.id},
        )

    def submit_switch_release(self, profile_id: str, version: str) -> Operation:
        """Подать операцию ``profile.switch_release`` (T-3.14.10, FR-REG-17).

        Демо-режим — ``system.demo`` (409); неизвестный профиль —
        ``profile.not_found`` (404); версия не формата MAJOR.MINOR.PATCH —
        ``store.version_invalid`` (400); уже закреплена эта же версия —
        ``profile.version_same`` (400); без клиента ``sbx`` — ``system.no_sbx``
        (503). Сама операция закрепляет версию и удаляет песочницу профиля,
        если она есть; запуск новой версии — отдельная операция ``profile.launch``,
        которую подаёт интерфейс после успеха (если песочница была).
        """
        if self._demo:
            raise CodeError(
                ErrorBody(
                    code="system.demo",
                    params={"action": "profile.switch_release"},
                    technical="profile action switch_release is unavailable in demo mode",
                )
            )
        profile = self._profiles.require_profile(profile_id)
        checked = version.strip()
        if re.fullmatch(IMAGE_VERSION_PATTERN, checked) is None:
            raise CodeError(
                ErrorBody(
                    code="store.version_invalid",
                    params={"version": checked},
                    technical=f"release version {checked!r} is invalid",
                )
            )
        current = (profile.image_version or "").strip()
        if current == checked:
            raise CodeError(
                ErrorBody(
                    code="profile.version_same",
                    params={"id": profile.id, "version": checked},
                    technical=f"profile {profile.id} is already pinned to version {checked}",
                )
            )
        self.require_client()
        name = profile.sandbox.name or profile.image or profile.id
        return self._engine.submit(
            lambda ctx: run_switch_release(ctx, self, profile.id, checked),
            type="profile.switch_release",
            title=Localized(
                code="op.profile.switch_release",
                params={"id": profile.id, "title": profile.title},
            ),
            object=name,
            params={"profile_id": profile.id, "version": checked},
        )


def _profile_version(profile: Profile) -> str:
    """Закреплённая версия образа профиля; пустая строка — версия не закреплена."""
    return (profile.image_version or "").strip()


def _profile_id_base(image: str) -> str:
    """Идентификатор профиля из имени образа: нижний регистр, латиница, цифры, дефис."""
    cleaned = re.sub(r"[^a-z0-9-]+", "-", image.lower())
    cleaned = re.sub(r"-{2,}", "-", cleaned).strip("-")
    if not cleaned:
        cleaned = "image"
    if not cleaned[0].isalnum():
        cleaned = f"image-{cleaned}"
    if len(cleaned) < 2:
        cleaned = f"{cleaned}-image"
    return cleaned[:63]


def _profile_id_with_suffix(base: str, index: int) -> str:
    """Идентификатор с суффиксом ``-2``, ``-3``… в пределах 63 символов."""
    if index <= 1:
        return base
    suffix = f"-{index}"
    return f"{base[: 63 - len(suffix)]}{suffix}"


__all__ = ["LaunchService"]
