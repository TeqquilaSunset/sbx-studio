"""Маршрут событий `/events`: WebSocket-поток через концентратор (10.6.5).

Роутер собирается без префикса; корень композиции подключает его с префиксом
версии. Проверки Origin и cookie — на стороне корня композиции.
"""

from __future__ import annotations

from fastapi import APIRouter, WebSocket

from sbx_studio.events.ws import EventsHub


def build_events_router(hub: EventsHub) -> APIRouter:
    """Маршрут `/events` (WebSocket); логика доставки — в концентраторе."""
    router = APIRouter()

    @router.websocket("/events")
    async def events_socket(websocket: WebSocket) -> None:
        await hub.handle(websocket)

    return router
