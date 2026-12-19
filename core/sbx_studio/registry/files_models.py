"""Модели клиента файловых хранилищ (T-3.1.5, FR-REG-03/05/06/07).

Результаты методов `FileStoreClient` и шаг проверки соединения. Поля — camelCase
(`CamelModel`), время — UTC; пользовательские тексты объяснений передаются кодом
(`Localized`) и переводятся интерфейсом.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field

from sbx_studio.shared.models import CamelModel, UtcDateTime
from sbx_studio.shared.text import Localized

type StoreCheckStatus = Literal["ok", "failed", "skipped"]
type StoreCheckCode = Literal["dns", "tls", "auth", "catalog"]


class StoreCheckStep(CamelModel):
    """Шаг проверки соединения: код шага, результат, объяснение и действие.

    `code` — идентификатор шага (`dns`, `tls`, `auth`, `catalog`); `status` —
    `ok`, `failed` или `skipped`; `explanation` — текст для интерфейса (код и
    параметры); `hint` — код подсказки-действия, если шаг требует действий.
    """

    code: StoreCheckCode
    status: StoreCheckStatus
    explanation: Localized
    hint: str | None = None


class FileStoreRelease(CamelModel):
    """Выпуск файлового хранилища: запись каталога и описание релиза GitHub.

    `reference` — ссылка на тар или релиз для каталога; в `index.json` не
    пишется (при чтении каталога заполняется клиентом по раскладке хранилища).
    """

    image: str
    version: str
    size: int
    sha256: str | None = None
    created_at: UtcDateTime | None = None
    title: str | None = None
    digest: str | None = None
    reference: str | None = None


class FileStoreHead(CamelModel):
    """Наличие тара выпуска в хранилище: размер и метаданные при наличии (HEAD)."""

    image: str
    version: str
    exists: bool
    size: int | None = None
    etag: str | None = None
    sha256: str | None = None


class FileStorePublishResult(CamelModel):
    """Итог публикации: ссылка, размер, сумма и дата выпуска."""

    image: str
    version: str
    url: str
    size: int
    sha256: str
    created_at: UtcDateTime


class FileStoreFetchResult(CamelModel):
    """Итог скачивания: размер, сумма и паспорт (`manifest.json`)."""

    image: str
    version: str
    size: int
    sha256: str
    manifest: dict[str, Any] = Field(default_factory=dict)


__all__ = [
    "FileStoreFetchResult",
    "FileStoreHead",
    "FileStorePublishResult",
    "FileStoreRelease",
    "StoreCheckCode",
    "StoreCheckStatus",
    "StoreCheckStep",
]
