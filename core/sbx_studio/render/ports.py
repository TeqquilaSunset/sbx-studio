"""Протоколы стыков рендера и значения-носители данных (разделы 10.8, 10.2).

Чистый рендер берёт модели каталогов напрямую из `sbx_studio.catalogs.models` —
это данные, а не служба. Через протоколы идут только стыки с внешними
службами: библиотека, кэш и загрузка ассетов, метаданные выпусков. Контекст и
двигатель операций берутся из `ops.engine` — общего контракта (10.6.2).
Реализации протоколов (HTTP-клиент из `platform.http`, сервис библиотеки)
подставляет композиция в `app/`; тесты — свои заглушки.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol, runtime_checkable

from sbx_studio.library.models import Image, NetworkGroup, Provider
from sbx_studio.ops.engine import OperationContext, OperationEngine, OperationHandler
from sbx_studio.shared.models import DownloadProgress
from sbx_studio.shared.problems import Issue

__all__ = [
    "AssetFetcher",
    "AssetProgressCallback",
    "AssetRef",
    "AssetStore",
    "CertificateSource",
    "GroupSource",
    "LibraryChecker",
    "LibraryPort",
    "MetadataFetcher",
    "OperationContext",
    "OperationEngine",
    "OperationHandler",
    "ProviderSource",
]


@dataclass(frozen=True)
class AssetRef:
    """Ассет кита: адрес, хеш и целевой путь; скачивание — вне чистого рендера (10.8, п.4)."""

    url: str
    digest: str
    algorithm: str  # "sha256" или "sha512" — из официального источника выпуска
    target: str  # путь внутри каталога кита, всегда начинается с "assets/"
    size: int | None = None


@dataclass(frozen=True)
class GroupSource:
    """Сетевая группа с её идентификатором — именем файла без расширения (5.2, п.1)."""

    name: str
    model: NetworkGroup


@dataclass(frozen=True)
class ProviderSource:
    """Провайдер с его идентификатором — именем файла без расширения (5.2, п.1)."""

    name: str
    model: Provider


@dataclass(frozen=True)
class CertificateSource:
    """Сертификат библиотеки: имя, хеш содержания PEM-файла и путь к нему.

    Путь нужен шагу размещения ассетов: сертификат попадает в кит файловым
    ассетом (`file:certs/<имя>.pem`) и копируется из библиотеки, а не скачивается.
    """

    name: str
    sha256: str
    path: Path | None = None


@runtime_checkable
class LibraryPort(Protocol):
    """Чтение разобранных моделей библиотеки; отсутствие сущности — CodeError."""

    def image(self, name: str) -> Image: ...

    def network_groups(self, ids: Sequence[str]) -> list[GroupSource]: ...

    def provider(self, name: str) -> ProviderSource: ...

    def certificate(self, name: str) -> CertificateSource: ...

    def validate_issues(self) -> list[Issue]:
        """Замечания проверки всей библиотеки; отбор по документу делает вызывающий."""
        ...


@runtime_checkable
class AssetStore(Protocol):
    """Кэш ассетов на хосте (T-1.6.4): чтение по хешу и запись скачанного.

    Кэш пополняется каждым успешным скачиванием: другой образ или другая
    библиотека с тем же ассетом больше не выходит в сеть.
    """

    def locate(self, digest: str) -> Path | None: ...

    def store(self, digest: str, source: Path) -> None: ...


#: Событие прогресса загрузки: скачано байт, всего байт (или None), байт в секунду, «стоит».
AssetProgressCallback = Callable[[DownloadProgress], None]


@runtime_checkable
class AssetFetcher(Protocol):
    """Загрузка ассета на хост с проверкой хеша (реализация — `platform.http`).

    `on_progress` вызывается из цикла событий не чаще нескольких раз в секунду;
    загрузчик об отмене операции не знает — его снимает служба рендера.
    """

    async def fetch(
        self,
        asset: AssetRef,
        destination: Path,
        *,
        on_progress: AssetProgressCallback | None = None,
    ) -> Path: ...


@runtime_checkable
class MetadataFetcher(Protocol):
    """Живые метаданные выпусков поставщика (реализация — `platform.http`)."""

    async def fetch_json(self, url: str) -> object: ...


@runtime_checkable
class LibraryChecker(Protocol):
    """Проверка библиотеки тем обработчиком, что даёт пакет библиотеки (T-1.6.5)."""

    async def __call__(self, ctx: OperationContext) -> list[Issue]: ...
