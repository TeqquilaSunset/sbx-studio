"""Обработчики операций навыков агентов: ``skills.add/import/update/remove``.

Каждая операция состоит из шага команды (``add``, ``import``, ``update``,
``remove``) и шага сверки ``verify``: список навыков читается заново после
команды, добавленные имена должны появиться, удалённое — пропасть; иначе
операция завершается ошибкой ``skills.verify_failed``. Импорт перед командой
берёт предпросмотр, чтобы знать ожидаемые имена. Длительные команды ``add`` и
``update`` отменяются событием ``ctx.cancel`` (клиент ждёт его тактом 0,2 с).
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from sbx_studio.ops.models import LogLevel, StepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized, Params

if TYPE_CHECKING:
    from sbx_studio.ops.engine import OperationContext
    from sbx_studio.sbx.commands.skills import SkillsListing
    from sbx_studio.skills.service import SkillsService

_STEP_TITLES: dict[str, str] = {
    "add": "step.skills.add",
    "import": "step.skills.import",
    "update": "step.skills.update",
    "remove": "step.skills.remove",
    "verify": "step.skills.verify",
}


def _step_title(step_id: str) -> Localized:
    return Localized(code=_STEP_TITLES[step_id])


def _verify_failed(
    ctx: OperationContext,
    *,
    params: Params,
    technical: str,
    detail: Params,
) -> CodeError:
    ctx.step("verify", _step_title("verify"), StepStatus.FAILED, detail=detail)
    return CodeError(
        ErrorBody(
            code="skills.verify_failed",
            params=params,
            technical=technical,
        )
    )


async def _verify_present(
    ctx: OperationContext,
    listing: SkillsListing,
    expected: list[str],
    *,
    what: str,
) -> None:
    """Шаг ``verify``: перечисленные навыки должны быть в свежем списке."""
    await checkpoint(ctx)
    ctx.step("verify", _step_title("verify"), StepStatus.RUNNING)
    present = set(listing.skills)
    missing = [name for name in expected if name not in present]
    if missing:
        await ctx.log(
            f"{what}: skills not found after command: {', '.join(missing)}",
            level=LogLevel.ERROR,
        )
        raise _verify_failed(
            ctx,
            params={"names": ", ".join(missing)},
            technical=f"skills not found after {what}: {missing}",
            detail={"missing": len(missing)},
        )
    await ctx.log(f"verified: {len(listing.skills)} skill(s) installed")
    ctx.step(
        "verify",
        _step_title("verify"),
        StepStatus.SUCCEEDED,
        detail={"count": len(listing.skills)},
    )


async def run_add(
    ctx: OperationContext,
    service: SkillsService,
    repository: str,
    names: list[str],
    force: bool,
) -> None:
    api = service.require_client()
    await checkpoint(ctx)
    ctx.step("add", _step_title("add"), StepStatus.RUNNING)
    suffix = "".join(f" --skill {name}" for name in names)
    await ctx.log(f"command: sbx skills add {repository}{suffix}{' --force' if force else ''}")
    try:
        listing = await call_cli(
            ctx,
            api,
            api.add_skills,
            repository,
            list(names),
            force=force,
            cancel=ctx.cancel,
        )
    except CodeError:
        ctx.step("add", _step_title("add"), StepStatus.FAILED)
        raise
    ctx.step(
        "add",
        _step_title("add"),
        StepStatus.SUCCEEDED,
        detail={"added": len(names) if names else len(listing.skills)},
    )
    if names:
        await _verify_present(ctx, listing, list(names), what="skills add")
    else:
        await checkpoint(ctx)
        ctx.step("verify", _step_title("verify"), StepStatus.RUNNING)
        await ctx.log(f"verified: {len(listing.skills)} skill(s) installed")
        ctx.step(
            "verify",
            _step_title("verify"),
            StepStatus.SUCCEEDED,
            detail={"count": len(listing.skills)},
        )


async def run_import(ctx: OperationContext, service: SkillsService, force: bool) -> None:
    api = service.require_client()
    await checkpoint(ctx)
    ctx.step("import", _step_title("import"), StepStatus.RUNNING)
    try:
        preview = await call_cli(ctx, api, api.preview_skills_import)
        await ctx.log(
            f"skills import preview: {preview.total} skill(s), {len(preview.items)} item(s)"
        )
        await ctx.log(f"command: sbx skills import{' --force' if force else ''}")
        listing = await call_cli(ctx, api, api.import_skills, force=force)
    except CodeError:
        ctx.step("import", _step_title("import"), StepStatus.FAILED)
        raise
    ctx.step(
        "import",
        _step_title("import"),
        StepStatus.SUCCEEDED,
        detail={"imported": preview.total},
    )
    await _verify_present(
        ctx,
        listing,
        [item.name for item in preview.items],
        what="skills import",
    )


async def run_update(ctx: OperationContext, service: SkillsService, names: list[str]) -> None:
    api = service.require_client()
    await checkpoint(ctx)
    ctx.step("update", _step_title("update"), StepStatus.RUNNING)
    try:
        before: SkillsListing = await call_cli(ctx, api, api.list_skills)
        target = list(names) if names else list(before.skills)
        suffix = "".join(f" {name}" for name in names)
        await ctx.log(f"command: sbx skills update{suffix}")
        listing = await call_cli(
            ctx,
            api,
            api.update_skills,
            list(names),
            cancel=ctx.cancel,
        )
    except CodeError:
        ctx.step("update", _step_title("update"), StepStatus.FAILED)
        raise
    ctx.step(
        "update",
        _step_title("update"),
        StepStatus.SUCCEEDED,
        detail={"updated": len(target)},
    )
    await _verify_present(ctx, listing, target, what="skills update")


async def run_remove(ctx: OperationContext, service: SkillsService, name: str) -> None:
    api: SbxApi = service.require_client()
    await checkpoint(ctx)
    ctx.step("remove", _step_title("remove"), StepStatus.RUNNING)
    await ctx.log(f"command: sbx skills rm {name} --force")
    try:
        listing = await call_cli(ctx, api, api.remove_skill, name)
    except CodeError:
        ctx.step("remove", _step_title("remove"), StepStatus.FAILED)
        raise
    ctx.step(
        "remove",
        _step_title("remove"),
        StepStatus.SUCCEEDED,
        detail={"removed": 1},
    )
    await checkpoint(ctx)
    ctx.step("verify", _step_title("verify"), StepStatus.RUNNING)
    if name in set(listing.skills):
        await ctx.log(f"skill {name} is still present after removal", level=LogLevel.ERROR)
        raise _verify_failed(
            ctx,
            params={"name": name},
            technical=f"skill {name} is still present after removal",
            detail={"removed": False},
        )
    await ctx.log(f"verified: skill {name} is removed")
    ctx.step(
        "verify",
        _step_title("verify"),
        StepStatus.SUCCEEDED,
        detail={"removed": True},
    )


__all__ = ["run_add", "run_import", "run_remove", "run_update"]
