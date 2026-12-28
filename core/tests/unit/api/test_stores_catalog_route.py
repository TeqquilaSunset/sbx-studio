"""Маршрут каталога хранилища: отключение клиента останавливает чтение (T-3.13.19)."""

from __future__ import annotations

import asyncio
from typing import Any, cast

import pytest

from sbx_studio.api import stores as stores_api
from sbx_studio.api.errors import ApiError
from sbx_studio.api.stores import build_stores_router
from sbx_studio.registry.operations import StoreCatalog
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody


class _SlowCatalogOperations:
    """Подделка службы: запоминает прочитанные репозитории и проверяет отмену."""

    def __init__(self) -> None:
        self.read: list[str] = []
        self.delay = 0.04

    async def catalog(self, store_id: str, *, is_cancelled: Any = None) -> StoreCatalog:
        for repo in ("first", "second"):
            if is_cancelled is not None and is_cancelled():
                raise CodeError(ErrorBody(code="store.transfer_cancelled", technical="cancelled"))
            self.read.append(repo)
            await asyncio.sleep(self.delay)
        return StoreCatalog(store=store_id, checked_at=utcnow(), items=[])


class _DisconnectingRequest:
    """Запрос, который сообщает об отключении на заданной проверке."""

    def __init__(self, disconnect_on_call: int = 2) -> None:
        self.disconnect_on_call = disconnect_on_call
        self.calls = 0

    async def is_disconnected(self) -> bool:
        self.calls += 1
        return self.calls >= self.disconnect_on_call


def _catalog_endpoint(operations: Any) -> Any:
    router = build_stores_router(cast(Any, object()), cast(Any, operations))
    for route in router.routes:
        if getattr(route, "path", None) == "/stores/{store_id}/catalog":
            return cast(Any, route).endpoint
    raise AssertionError("маршрут каталога не найден")


async def test_disconnect_stops_catalog_read(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(stores_api, "CATALOG_DISCONNECT_CHECK_S", 0.01)
    operations = _SlowCatalogOperations()
    request = _DisconnectingRequest()
    endpoint = _catalog_endpoint(operations)

    with pytest.raises(ApiError) as caught:
        await endpoint("corp", request)

    assert caught.value.body.code == "store.transfer_cancelled"
    assert operations.read == ["first"]
    assert request.calls >= 2
