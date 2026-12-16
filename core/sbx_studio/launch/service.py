"""Служба запуска профиля: подача операции ``profile.launch`` (T-2.4.5..7, 9, 11).

Операция задаётся профилем и выполняется обработчиком ``operations.run_launch``:
проверка папок, образа и шаблона (или импорт тара), создание либо запуск
песочницы, связь рабочей папки, правила сети, пароль сервера до первого
запуска, ожидание сервера, проверка защиты и открытие выбранного клиента.
"""

from __future__ import annotations

from collections.abc import Callable

import httpx

from sbx_studio.launch.operations import run_launch
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import Operation
from sbx_studio.platform.opener import open_url
from sbx_studio.profiles.service import ProfileService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized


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
    ) -> None:
        self._profiles = profiles
        self._client = client
        self._engine = engine
        self._library = library
        self._opener = opener
        self._transport = transport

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

    def require_client(self) -> SbxApi:
        if self._client is None:
            raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
        return self._client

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
        )


__all__ = ["LaunchService"]
