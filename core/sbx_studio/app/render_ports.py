"""Реализации портов рендера поверх `platform/http` и службы библиотеки.

Порты описаны в `render/ports.py`; подставляет их корень композиции. Сеть —
только через `platform/http.py` (прокси, truststore, сокрытие в журналах).
В демо-режиме сетевые порты не подаются вовсе: рендер работает, ассеты
честно помечаются «missing», обращений к сети нет (NFR-PKG-05).
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
from collections.abc import Sequence
from pathlib import Path
from typing import cast

from sbx_studio.library.models import Image
from sbx_studio.library.service import Library
from sbx_studio.ops.engine import OperationContext
from sbx_studio.platform.http import (
    DownloadProgress,
    create_client,
    download_asset,
)
from sbx_studio.render.ports import (
    AssetRef,
    CertificateSource,
    GroupSource,
    LibraryChecker,
    ProviderSource,
)
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.scrubber import SecretScrubber

_logger = logging.getLogger("sbx_studio.render.ports")


class BoundLibraryPort:
    """`LibraryPort` поверх одной библиотеки; отсутствие сущности — `CodeError`.

    Библиотека фиксируется при создании порта: операция из очереди рендера
    читает входы той библиотеки, для которой была подана, даже если текущая
    библиотека сменилась, — входы и каталог кита остаются согласованы.
    """

    def __init__(self, library: Library) -> None:
        self._library = library

    def image(self, name: str) -> Image:
        return cast(Image, self._library.read_document("image", name).model)

    def network_groups(self, ids: Sequence[str]) -> list[GroupSource]:
        return [
            GroupSource(group_id, self._library.read_document("group", group_id).model)
            for group_id in ids
        ]

    def provider(self, name: str) -> ProviderSource:
        return ProviderSource(name, self._library.read_document("provider", name).model)

    def certificate(self, name: str) -> CertificateSource:
        path = self._library.resolve_path(f"certs/{name}.pem")
        if not path.is_file():
            raise CodeError(ErrorBody(code="library.certificate_not_found", params={"name": name}))
        return CertificateSource(name, hashlib.sha256(path.read_bytes()).hexdigest(), path)

    def validate_issues(self) -> list[Issue]:
        """Замечания проверки всей библиотеки (отбор по образу делает вызывающий)."""
        return self._library.validate().issues


class HttpAssetStore:
    """Кэш ассетов на хосте: `<каталог данных>/assets/<хеш>`; только диск."""

    def __init__(self, root: Path) -> None:
        self._root = root

    def locate(self, digest: str) -> Path | None:
        candidate = self._root / digest.lower()
        return candidate if candidate.is_file() else None


class HttpAssetFetcher:
    """Загрузка ассета через `download_asset` с докачкой и проверкой хеша.

    Прогресс внутри загрузки идёт в журнал ядра; прогресс операции (по ассетам)
    считает сама служба рендера — протокол `AssetFetcher` контекст операции не
    передаёт.
    """

    def __init__(self, *, scrubber: SecretScrubber | None = None) -> None:
        self._scrubber = scrubber

    async def fetch(self, asset: AssetRef, destination: Path) -> Path:
        destination.parent.mkdir(parents=True, exist_ok=True)
        client = create_client(scrubber=self._scrubber)
        try:
            return await download_asset(
                client,
                asset.url,
                destination,
                expected_digest=asset.digest,
                algorithm=asset.algorithm,
                progress=lambda progress: _log_progress(asset, progress),
            )
        finally:
            await client.aclose()


class HttpMetadataFetcher:
    """Метаданные выпусков: GET по адресу; разбор делает `render.versions`."""

    def __init__(self, *, scrubber: SecretScrubber | None = None) -> None:
        self._scrubber = scrubber

    async def fetch_json(self, url: str) -> object:
        client = create_client(scrubber=self._scrubber)
        try:
            response = await client.get(url)
        finally:
            await client.aclose()
        if response.status_code != 200:
            raise CodeError(
                ErrorBody(
                    code="asset.download.failed",
                    technical=f"GET {url} failed with {response.status_code}",
                    params={"status": response.status_code, "url": url},
                )
            )
        return response.json()


def library_checker(bound: Library) -> LibraryChecker:
    """Проверка библиотеки тем, что даёт пакет библиотеки (`FR-LIB-05`).

    Как и порт входов, привязана к библиотеке, снятой при создании службы:
    операция проверяет ту библиотеку, какой была подана, даже если текущая
    сменилась, пока операция ждала очереди.
    """

    async def check(ctx: OperationContext) -> list[Issue]:
        del ctx  # точки отмены между шагами делает сама служба рендера
        return await asyncio.to_thread(lambda: bound.validate().issues)

    return check


def _log_progress(asset: AssetRef, progress: DownloadProgress) -> None:
    """Состояние загрузки — в журнал ядра: видно «качается» и «стоит» (FR-IMG-10)."""
    total = "unknown" if progress.total is None else f"{progress.done}/{progress.total}"
    state = "stalled" if progress.stalled else "downloading"
    rate = "" if progress.rate is None else f", {int(progress.rate)} B/s"
    _logger.info("asset %s: %s, %s%s", asset.target, total, state, rate)


__all__ = [
    "BoundLibraryPort",
    "HttpAssetFetcher",
    "HttpAssetStore",
    "HttpMetadataFetcher",
    "library_checker",
]
