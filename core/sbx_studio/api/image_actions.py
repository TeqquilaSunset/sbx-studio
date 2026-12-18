"""Маршруты состояния образов: список состояний и состояние образа (T-3.9.5).

Роутер без префикса; версию ``/api/v1`` добавляет корень композиции. Логики
здесь нет: служба действий образа отдаёт состояние. Маршрут ``/images/states``
подключается раньше ``/images/{image_id}``, иначе ``states`` попал бы в параметр.
"""

from __future__ import annotations

import asyncio

from fastapi import APIRouter

from sbx_studio.api.library import call_service
from sbx_studio.library.image_actions import ImageActions, ImageState


def build_image_actions_router(actions: ImageActions) -> APIRouter:
    """Роутер состояния образов; зависимости готовые — логики в api нет."""
    router = APIRouter()

    @router.get("/images/states", response_model=list[ImageState])
    async def list_image_states() -> list[ImageState]:
        """Состояние всех образов текущей библиотеки."""
        return await asyncio.to_thread(call_service, actions.states)

    @router.get("/images/{image_id}/state", response_model=ImageState)
    async def read_image_state(image_id: str) -> ImageState:
        """Состояние образа: сборка, расхождение состава и ссылки."""
        return await asyncio.to_thread(call_service, lambda: actions.state(image_id))

    return router


__all__ = ["build_image_actions_router"]
