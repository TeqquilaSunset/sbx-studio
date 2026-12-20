"""Сборка части «Псевдотерминал»: служба сеансов, маршруты и остановка (FR-SBX-08, 10.60).

Корень композиции вызывает ``build_pty_part(client, publish=…)``, подключает
роутер с префиксом версии, ``startup`` — до строки готовности, ``shutdown`` —
после закрытия сокета: все живые сеансы закрываются с общим бюджетом времени.
Без клиента ``sbx`` открытие сеанса отвечает 503 ``system.no_sbx``; в демо-режиме
сеанс имитируется.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.pty import build_pty_router
from sbx_studio.pty.service import PtyService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.text import Params

#: Публикация события в шину ядра: конверт собирает шина, возврат не нужен.
Publish = Callable[[str, Params], object]


@dataclass
class PtyPart:
    """Служба сеансов терминала, её маршруты и точки жизненного цикла."""

    service: PtyService
    router: APIRouter

    async def startup(self) -> None:
        """До строки готовности: служба запоминает цикл событий."""
        await self.service.startup()

    async def shutdown(self) -> None:
        """Остановка ядра: живые сеансы закрываются с общим бюджетом времени."""
        await self.service.shutdown()


def build_pty_part(client: SbxApi | None, *, publish: Publish) -> PtyPart:
    """Собирает службу сеансов терминала поверх адаптера ``sbx``."""
    service = PtyService(client=client, publish=publish)
    return PtyPart(service=service, router=build_pty_router(service))


__all__ = ["PtyPart", "Publish", "build_pty_part"]
