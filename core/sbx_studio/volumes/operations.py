"""Обработчик операции ``system.volume_remove``: удаление постоянного тома.

Шаги: ``check`` (том есть и свободен), ``remove`` (``sbx volume rm``) и
``verify`` (тома нет в списке). Ошибки те же, что у синхронного удаления:
``volume.not_found``, ``volume.in_use`` с подсказкой ``volume.hint.remove_sandbox``
и ``volume.remove_failed``. Тип операции вносит в реестр оркестратор.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import checkpoint
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.text import Localized

if TYPE_CHECKING:
    from sbx_studio.volumes.service import VolumeService

VOLUME_REMOVE_TYPE = "system.volume_remove"

_STEP_TITLES: dict[str, str] = {
    "check": "step.volume.check",
    "remove": "step.volume.remove",
    "verify": "step.volume.verify",
}


def _title(step_id: str) -> Localized:
    return Localized(code=_STEP_TITLES[step_id])


async def run_remove(ctx: OperationContext, service: VolumeService, name: str) -> None:
    """Удаляет постоянный том по шагам с журналом, шагами и точками отмены."""
    service.require_client()
    await checkpoint(ctx)
    ctx.step("check", _title("check"), StepStatus.RUNNING)
    try:
        view = await asyncio.to_thread(service.check_removable, name)
    except CodeError as error:
        await ctx.log(f"volume {name} cannot be removed: {error.body.code}", level=LogLevel.ERROR)
        ctx.step("check", _title("check"), StepStatus.FAILED)
        raise
    await ctx.log(f"volume {name} is free; owner sandbox {view.sandbox}")
    ctx.step("check", _title("check"), StepStatus.SUCCEEDED, detail={"sandbox": view.sandbox})
    await checkpoint(ctx)

    ctx.step("remove", _title("remove"), StepStatus.RUNNING)
    try:
        await asyncio.to_thread(service.delete_volume, name)
    except CodeError as error:
        await ctx.log(f"removing volume {name} failed: {error.body.code}", level=LogLevel.ERROR)
        ctx.step("remove", _title("remove"), StepStatus.FAILED)
        raise
    await ctx.log(f"volume {name} removed")
    ctx.step("remove", _title("remove"), StepStatus.SUCCEEDED)
    await checkpoint(ctx)

    ctx.step("verify", _title("verify"), StepStatus.RUNNING)
    try:
        await asyncio.to_thread(service.ensure_removed, name)
    except CodeError as error:
        await ctx.log(
            f"volume {name} is still listed after removal: {error.body.code}",
            level=LogLevel.ERROR,
        )
        ctx.step("verify", _title("verify"), StepStatus.FAILED)
        raise
    await ctx.log(f"volume {name} absence verified")
    ctx.step("verify", _title("verify"), StepStatus.SUCCEEDED)


__all__ = ["VOLUME_REMOVE_TYPE", "run_remove"]
