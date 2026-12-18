"""Маршруты мастера первого запуска (FR-ONB-01..08, FR-ONB-10, SC-23).

Бизнес-логики нет: состояние и живые факты отдаёт служба онбординга,
операции подаются через неё же. Неизвестный шаг — 404, без клиента ``sbx``
операции SSH отвечают 503 ``system.no_sbx``, ошибки библиотеки переводятся по
таблице статусов пакета библиотеки.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Literal

from fastapi import APIRouter
from pydantic import Field

from sbx_studio.api.errors import ApiError, not_found
from sbx_studio.api.library import translate_error
from sbx_studio.onboarding.service import OnboardingService, OnboardingView
from sbx_studio.ops.models import Operation
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import LibraryRef


class OnboardingStepBody(CamelModel):
    """Новый статус шага: ``pending``, ``done`` или ``skipped``."""

    status: Literal["pending", "done", "skipped"]


class OnboardingFinishBody(CamelModel):
    """Завершение мастера; ``skipped`` помечает оставшиеся шаги пропущенными."""

    skipped: bool = False


class OnboardingLibraryBody(CamelModel):
    """Папка для стартовой библиотеки (абсолютный путь)."""

    path: str = Field(min_length=1)


def _translate(error: CodeError) -> Exception:
    if error.body.code == "onboarding.step_unknown":
        return not_found(
            error.body.code,
            params=dict(error.body.params),
            technical=error.body.technical,
        )
    if error.body.code == "system.no_sbx":
        return ApiError(
            503,
            error.body.code,
            technical=error.body.technical or "sbx client is unavailable",
        )
    return translate_error(error)


def build_onboarding_router(service: OnboardingService) -> APIRouter:
    """Роутер мастера; префикс ``/api/v1`` добавляет корень композиции."""
    router = APIRouter()

    @router.get("/onboarding", response_model=OnboardingView)
    async def read_onboarding() -> OnboardingView:
        return await service.view()

    @router.post("/onboarding/steps/{step_id}", response_model=OnboardingView)
    async def update_onboarding_step(step_id: str, body: OnboardingStepBody) -> OnboardingView:
        try:
            await asyncio.to_thread(service.set_step, step_id, body.status)
        except CodeError as error:
            raise _translate(error) from error
        return await service.view()

    @router.post("/onboarding/finish", response_model=OnboardingView)
    async def finish_onboarding(body: OnboardingFinishBody) -> OnboardingView:
        await asyncio.to_thread(service.finish, skipped=body.skipped)
        return await service.view()

    @router.post(
        "/onboarding/library",
        status_code=201,
        response_model=LibraryRef,
    )
    async def create_onboarding_library(body: OnboardingLibraryBody) -> LibraryRef:
        try:
            return await asyncio.to_thread(service.create_library, Path(body.path))
        except CodeError as error:
            raise _translate(error) from error

    @router.post("/onboarding/policy", status_code=202, response_model=Operation)
    async def apply_onboarding_policy() -> Operation:
        return await service.submit_policy_apply()

    @router.post("/onboarding/telemetry", status_code=202, response_model=Operation)
    async def disable_onboarding_telemetry() -> Operation:
        return await service.submit_telemetry_disable()

    @router.post("/onboarding/ssh", status_code=202, response_model=Operation)
    async def setup_onboarding_ssh() -> Operation:
        try:
            return await service.submit_ssh_setup()
        except CodeError as error:
            raise _translate(error) from error

    @router.post("/onboarding/ssh/remove", status_code=202, response_model=Operation)
    async def remove_onboarding_ssh() -> Operation:
        try:
            return await service.submit_ssh_remove()
        except CodeError as error:
            raise _translate(error) from error

    return router


__all__ = [
    "OnboardingFinishBody",
    "OnboardingLibraryBody",
    "OnboardingStepBody",
    "build_onboarding_router",
]
