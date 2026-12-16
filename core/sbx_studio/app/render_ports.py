"""Реализации портов рендера поверх `platform/http` и службы библиотеки.

Порты описаны в `render/ports.py`; подставляет их корень композиции. Сеть —
только через `platform/http.py` (прокси, truststore, сокрытие в журналах).
В демо-режиме сетевые порты не подаются вовсе: рендер работает, ассеты
честно помечаются «missing», обращений к сети нет (NFR-PKG-05).
"""

from __future__ import annotations

import asyncio
import hashlib
import os
import shutil
from collections.abc import Sequence
from pathlib import Path
from typing import cast

from sbx_studio.library.models import Image
from sbx_studio.library.service import Library
from sbx_studio.ops.engine import OperationContext
from sbx_studio.platform.http import create_client, download_asset
from sbx_studio.render.ports import (
    AssetProgressCallback,
    AssetRef,
    CertificateSource,
    GroupSource,
    LibraryChecker,
    ProviderSource,
)
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.scrubber import SecretScrubber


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

    def store(self, digest: str, source: Path) -> None:
        """Кладёт проверенный файл в кэш атомарно; существующий не перезаписывает.

        Вызывается из потока: копирование большого файла не должно держать цикл.
        """
        self._root.mkdir(parents=True, exist_ok=True)
        target = self._root / digest.lower()
        if target.is_file():
            return
        temporary = target.with_name(f"{target.name}.part")
        shutil.copyfile(source, temporary)
        os.replace(temporary, target)


class HttpAssetFetcher:
    """Загрузка ассета через `download_asset` с докачкой, повторами и проверкой хеша.

    Прогресс отдаётся вызывающему (`on_progress`) — его служба рендера ведёт в
    журнал операции; сам загрузчик контекста операции не знает.
    """

    def __init__(self, *, scrubber: SecretScrubber | None = None) -> None:
        self._scrubber = scrubber

    async def fetch(
        self,
        asset: AssetRef,
        destination: Path,
        *,
        on_progress: AssetProgressCallback | None = None,
    ) -> Path:
        destination.parent.mkdir(parents=True, exist_ok=True)
        client = create_client(scrubber=self._scrubber)
        try:
            return await download_asset(
                client,
                asset.url,
                destination,
                expected_digest=asset.digest,
                algorithm=asset.algorithm,
                progress=on_progress,
            )
        except CodeError as error:
            if error.body.code != "asset.download.failed":
                raise
            # Сеть или прокси: у ошибки есть действие — повторить, докачка
            # продолжит с прерванного места (FR-IMG-13).
            raise CodeError(
                error.body.model_copy(update={"hints": ["asset.hint.retry"]})
            ) from error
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


__all__ = [
    "BoundLibraryPort",
    "HttpAssetFetcher",
    "HttpAssetStore",
    "HttpMetadataFetcher",
    "library_checker",
]
