"""Интерфейсы хранилищ образов: `StoreClient` и `Transfer` — без реализаций (11.10, D-20).

Реализации приходят в версии 0.2 (клиент OCI Distribution); операции `store.check`,
`store.publish`, `store.fetch` и класс параллельности `store:<id>` уже внесены в
реестр типов (`ops.types`). Пакеты кодируют против этих протоколов.
"""

from __future__ import annotations

from typing import Protocol

from sbx_studio.ops.engine import OperationContext
from sbx_studio.shared.text import Params


class StoreClient(Protocol):
    """Хранилище образов: проверка соединения и каталог (раздел 11.3, R-1)."""

    async def check(self, ctx: OperationContext) -> None:
        """Проверяет соединение; неудача — `CodeError` с кодом для интерфейса."""
        ...


class Transfer(Protocol):
    """Передача выпуска в хранилище и из него, с прогрессом (раздел 11.6, R-2…R-4)."""

    async def publish(self, ctx: OperationContext, release: Params) -> None:
        """Публикует подготовленный выпуск; `release` — паспорт выпуска (11.5.2)."""
        ...

    async def fetch(self, ctx: OperationContext, release: Params) -> None:
        """Скачивает выпуск; `release` — паспорт или ссылка на него."""
        ...
