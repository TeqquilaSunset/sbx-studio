"""Обработчик операции `image.build` (T-2.3.3, T-2.3.5).

Шаги: ожидание чужого рендера того же образа → сборщик → рендер (свои шаги
render: load/resolve/render/assets/write/verify) → сборка кита → проверки
образа → сохранение шаблона. Очистка сборочной песочницы выполняется всегда в
`finally` с момента запуска сборки — в том числе при отмене и сбое.

Блокирующие вызовы CLI идут в потоке; параллельно ждётся `ctx.cancel`.
Строки вывода CLI попадают в журнал операции по ходу команды: поток бегунка
кладёт их в `asyncio.Queue` через `call_soon_threadsafe`, а задача-выгребатель
пишет их в `ctx.log`. Путь каталога кита в журнал не пишется — только имя
образа и имя сборочной песочницы.
"""

from __future__ import annotations

import asyncio
import threading
import time
from collections.abc import Mapping
from functools import partial
from typing import TYPE_CHECKING, cast

from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import ACTIVE_STATUSES, LogLevel, StepStatus
from sbx_studio.pipeline.models import BuildReport
from sbx_studio.pipeline.runtime import LogBridge, call_cli, checkpoint, close_quietly
from sbx_studio.platform.builder import BuilderState
from sbx_studio.render.render import KIT_CHECKS_NAME
from sbx_studio.render.sources import SourceInputs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.build import CheckResult
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized, Params

if TYPE_CHECKING:
    from sbx_studio.pipeline.ports import BuilderPort
    from sbx_studio.pipeline.service import PipelineService

#: Коды заголовков шагов конвейера (тексты — в словарях интерфейса).
_STEP_TITLES: dict[str, str] = {
    "builder": "step.builder",
    "build": "step.build",
    "checks": "step.checks",
    "template": "step.template",
}

#: Как часто проверяется отмена при ожидании чужого рендера.
WAIT_POLL_SEC = 0.5


def _step_title(step_id: str) -> Localized:
    return Localized(code=_STEP_TITLES.get(step_id, f"step.{step_id}"))


async def _wait_for_render(ctx: OperationContext, service: PipelineService, name: str) -> None:
    """Ждёт активный рендер того же образа: иначе рендер и сборка пишут один кит."""
    engine = service.engine
    pending = [
        operation.id
        for operation in engine.list(limit=1000)
        if operation.type == "image.render"
        and operation.object == name
        and operation.status in ACTIVE_STATUSES
    ]
    if not pending:
        return
    await ctx.log(f"waiting for operation {pending[0]}")
    while True:
        if ctx.cancel.is_set():
            raise asyncio.CancelledError
        active = False
        for op_id in pending:
            operation = engine.get(op_id)
            if operation is not None and operation.status in ACTIVE_STATUSES:
                active = True
                break
        if not active:
            return
        await asyncio.sleep(WAIT_POLL_SEC)


async def _ensure_builder(ctx: OperationContext, builder: BuilderPort) -> BuilderState:
    """Поднимает собственный сборщик buildx, вывод docker идёт в журнал."""
    loop = asyncio.get_running_loop()
    bridge = LogBridge(ctx, loop)
    try:
        return await asyncio.to_thread(partial(builder.ensure, on_output=bridge.emit))
    finally:
        await close_quietly(bridge)


async def run_build(
    ctx: OperationContext,
    service: PipelineService,
    name: str,
    *,
    template: bool = True,
    tool_overrides: Mapping[str, str] | None = None,
) -> None:
    """Обработчик `image.build`: от рендера до шаблона и отчёта.

    `template=False` пропускает шаг шаблона; `tool_overrides` подменяют версии
    инструментов только в этой сборке (документ образа не меняется).
    """
    started = time.monotonic()
    client = service.client
    if client is None:
        raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
    image = service.ensure_image(name)
    version = image.version
    sandbox = service.sandbox_name(name, ctx.op_id)
    overrides = dict(tool_overrides or {})

    await _wait_for_render(ctx, service, name)
    await checkpoint(ctx)

    builder = service.builder
    ctx.step("builder", _step_title("builder"), StepStatus.RUNNING)
    if service.demo:
        builder = None
        ctx.step("builder", _step_title("builder"), StepStatus.SKIPPED, detail={"demo": True})
    else:
        if builder is None:
            raise CodeError(
                ErrorBody(code="builder.docker_missing", technical="builder is not configured")
            )
        state = await _ensure_builder(ctx, builder)
        await checkpoint(ctx)
        if state.error is not None or not state.running:
            code = state.error.code if state.error is not None else "builder.bootstrap_failed"
            params: Params = (
                dict(state.error.params)
                if state.error is not None
                else {"exitCode": None, "reason": "not_running"}
            )
            raise CodeError(
                ErrorBody(
                    code=code,
                    params=params,
                    technical=f"builder {state.name} is not running",
                )
            )
        ctx.step(
            "builder",
            _step_title("builder"),
            StepStatus.SUCCEEDED,
            detail={"builder": state.name, "driver": state.driver},
        )

    await checkpoint(ctx)
    await service.render.run_in_operation(ctx, name, tool_overrides=overrides or None)
    await checkpoint(ctx)
    kit_dir = service.kit_dir(name)
    checks_path = kit_dir / KIT_CHECKS_NAME
    if not checks_path.is_file():
        raise CodeError(
            ErrorBody(
                code="pipeline.checks_script_missing",
                params={"name": name},
                technical=f"checks script is missing in the kit of image {name}",
            )
        )

    cleanup_started = False
    try:
        await checkpoint(ctx)
        ctx.step("build", _step_title("build"), StepStatus.RUNNING)
        env_extra = builder.builder_env() if builder is not None else None
        build_started = time.monotonic()
        cleanup_started = True
        await ctx.log(f"building image {name} in sandbox {sandbox}")
        outcome = await call_cli(
            ctx,
            client,
            client.build_kit,
            sandbox,
            str(kit_dir),
            env_extra=env_extra,
            cancel=cast(threading.Event, ctx.cancel),
        )
        build_seconds = round(time.monotonic() - build_started, 1)
        kit_tag = outcome.kit_tag
        if kit_tag is None:
            kit_tag = await _kit_tag_by_digest(ctx, client, sandbox)
        if kit_tag is None:
            await ctx.log(
                f"kit tag for image {name} not found in build output or templates",
                level=LogLevel.WARNING,
            )
        ctx.step(
            "build",
            _step_title("build"),
            StepStatus.SUCCEEDED,
            detail={"kitTag": kit_tag, "seconds": build_seconds},
        )

        await checkpoint(ctx)
        script = await asyncio.to_thread(checks_path.read_text, encoding="utf-8")
        ctx.step("checks", _step_title("checks"), StepStatus.RUNNING)
        results = await call_cli(ctx, client, client.run_checks, sandbox, script)
        if not results:
            await ctx.log(
                "checks script produced no check-result lines",
                level=LogLevel.ERROR,
            )
            raise CodeError(
                ErrorBody(
                    code="pipeline.checks_unexpected",
                    params={"name": name},
                    technical="checks script produced no check-result lines",
                )
            )
        passed = sum(1 for item in results if item.status == "pass")
        failed = sum(1 for item in results if item.status == "fail")
        skipped = sum(1 for item in results if item.status == "skip")
        counts: Params = {"passed": passed, "failed": failed, "skipped": skipped}
        if failed:
            ctx.step("checks", _step_title("checks"), StepStatus.FAILED, detail=counts)
            await _write_report(
                ctx,
                service,
                await _make_report(
                    service,
                    started=started,
                    ctx=ctx,
                    name=name,
                    version=version,
                    kit_tag=kit_tag,
                    template=None,
                    checks=results,
                    sandbox=sandbox,
                    tool_overrides=overrides,
                ),
            )
            raise CodeError(
                ErrorBody(
                    code="pipeline.checks_failed",
                    params={"failed": failed, "total": len(results)},
                    technical=f"{failed} of {len(results)} image checks failed",
                )
            )
        ctx.step("checks", _step_title("checks"), StepStatus.SUCCEEDED, detail=counts)
        if not template:
            ctx.step(
                "template",
                _step_title("template"),
                StepStatus.SKIPPED,
                detail={"skipped": "no_template"},
            )
            await _write_report(
                ctx,
                service,
                await _make_report(
                    service,
                    started=started,
                    ctx=ctx,
                    name=name,
                    version=version,
                    kit_tag=kit_tag,
                    template=None,
                    checks=results,
                    sandbox=sandbox,
                    tool_overrides=overrides,
                    template_skipped=True,
                ),
            )
            return
        await _write_report(
            ctx,
            service,
            await _make_report(
                service,
                started=started,
                ctx=ctx,
                name=name,
                version=version,
                kit_tag=kit_tag,
                template=None,
                checks=results,
                sandbox=sandbox,
                tool_overrides=overrides,
            ),
        )

        await checkpoint(ctx)
        ctx.step("template", _step_title("template"), StepStatus.RUNNING)
        try:
            await call_cli(ctx, client, client.stop_sandbox, sandbox)
            reference = await call_cli(
                ctx, client, client.template_save, sandbox, f"{name}:{version}"
            )
        except SbxError:
            ctx.step("template", _step_title("template"), StepStatus.FAILED)
            raise
        ctx.step(
            "template",
            _step_title("template"),
            StepStatus.SUCCEEDED,
            detail={"template": reference},
        )
        await _write_report(
            ctx,
            service,
            await _make_report(
                service,
                started=started,
                ctx=ctx,
                name=name,
                version=version,
                kit_tag=kit_tag,
                template=reference,
                checks=results,
                sandbox=sandbox,
                tool_overrides=overrides,
            ),
        )
    finally:
        if cleanup_started:
            try:
                await asyncio.to_thread(client.remove_sandbox, sandbox)
            except Exception as error:
                code = error.body.code if isinstance(error, SbxError) else type(error).__name__
                await ctx.log(
                    f"could not remove build sandbox {sandbox}: {code}",
                    level=LogLevel.WARNING,
                )


async def run_check(ctx: OperationContext, service: PipelineService, name: str) -> None:
    """Обработчик `image.check`: проверки в чистой песочнице по шаблону отчёта."""
    client = service.client
    if client is None:
        raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
    await checkpoint(ctx)
    report = await asyncio.to_thread(service.report, name)
    if report is None or report.template is None:
        raise CodeError(
            ErrorBody(
                code="pipeline.template_missing",
                params={"name": name},
                hints=["pipeline.hint.build_first"],
                technical=f"image {name} has no built template to run checks in",
            )
        )
    checks_path = service.kit_dir(name) / KIT_CHECKS_NAME
    if not checks_path.is_file():
        raise CodeError(
            ErrorBody(
                code="pipeline.checks_script_missing",
                params={"name": name},
                technical=f"checks script is missing in the kit of image {name}",
            )
        )
    script = await asyncio.to_thread(checks_path.read_text, encoding="utf-8")
    sandbox = service.check_sandbox_name(name, ctx.op_id)
    cleanup_started = False
    try:
        await checkpoint(ctx)
        ctx.step("create", _step_title("create"), StepStatus.RUNNING)
        cleanup_started = True
        await ctx.log(f"creating check sandbox {sandbox} from {report.template}")
        try:
            await call_cli(ctx, client, client.create_from_template, sandbox, report.template)
        except SbxError:
            ctx.step("create", _step_title("create"), StepStatus.FAILED)
            raise
        ctx.step(
            "create",
            _step_title("create"),
            StepStatus.SUCCEEDED,
            detail={"sandbox": sandbox},
        )

        await checkpoint(ctx)
        ctx.step("checks", _step_title("checks"), StepStatus.RUNNING)
        results = await call_cli(ctx, client, client.run_checks, sandbox, script)
        if not results:
            await ctx.log(
                "checks script produced no check-result lines",
                level=LogLevel.ERROR,
            )
            raise CodeError(
                ErrorBody(
                    code="pipeline.checks_unexpected",
                    params={"name": name},
                    technical="checks script produced no check-result lines",
                )
            )
        passed = sum(1 for item in results if item.status == "pass")
        failed = sum(1 for item in results if item.status == "fail")
        skipped = sum(1 for item in results if item.status == "skip")
        counts: Params = {"passed": passed, "failed": failed, "skipped": skipped}
        updated = report.model_copy(
            update={
                "checks": results,
                "passed": passed,
                "failed": failed,
                "skipped": skipped,
                "checked_at": utcnow(),
                "checked_by": ctx.op_id,
            }
        )
        await asyncio.to_thread(service.write_report, updated)
        await ctx.log(f"build report updated for image {name}")
        if failed:
            ctx.step("checks", _step_title("checks"), StepStatus.FAILED, detail=counts)
            raise CodeError(
                ErrorBody(
                    code="pipeline.checks_failed",
                    params={"failed": failed, "total": len(results)},
                    technical=f"{failed} of {len(results)} image checks failed",
                )
            )
        ctx.step("checks", _step_title("checks"), StepStatus.SUCCEEDED, detail=counts)
    finally:
        if cleanup_started:
            ctx.step("cleanup", _step_title("cleanup"), StepStatus.RUNNING)
            try:
                await asyncio.to_thread(client.remove_sandbox, sandbox)
            except Exception as error:
                code = error.body.code if isinstance(error, SbxError) else type(error).__name__
                await ctx.log(
                    f"could not remove check sandbox {sandbox}: {code}",
                    level=LogLevel.WARNING,
                )
                ctx.step(
                    "cleanup",
                    _step_title("cleanup"),
                    StepStatus.FAILED,
                    detail={"error": str(code)},
                )
            else:
                ctx.step("cleanup", _step_title("cleanup"), StepStatus.SUCCEEDED)


async def _kit_tag_by_digest(ctx: OperationContext, client: SbxApi, sandbox: str) -> str | None:
    """Тег кита по digest образа сборочной песочницы (сборка из кеша)."""
    try:
        info = await call_cli(ctx, client, client.inspect, sandbox)
        digest = info.image_digest
        if not digest:
            return None
        # Полный список шаблонов: обычный отфильтрован от служебных образов сборщика.
        templates = await call_cli(ctx, client, client.list_all_templates)
    except SbxError as error:
        await ctx.log(
            f"kit tag lookup for image failed: {error.body.code}",
            level=LogLevel.WARNING,
        )
        return None
    for template in templates:
        if (
            template.repository.endswith("/sbx-kit-src")
            and template.digest == digest
            and template.tag
        ):
            return template.tag
    return None


async def _current_source_inputs(
    ctx: OperationContext, service: PipelineService, name: str
) -> SourceInputs | None:
    """Текущие хеши состава образа из библиотеки (не подменённого образа сборки)."""
    try:
        return await asyncio.to_thread(service.render.source_inputs, name)
    except Exception as error:
        code = error.body.code if isinstance(error, CodeError) else type(error).__name__
        await ctx.log(
            f"could not read source inputs of image {name}: {code}",
            level=LogLevel.WARNING,
        )
        return None


async def _make_report(
    service: PipelineService,
    *,
    started: float,
    ctx: OperationContext,
    name: str,
    version: str,
    kit_tag: str | None,
    template: str | None,
    checks: list[CheckResult],
    sandbox: str,
    tool_overrides: dict[str, str],
    template_skipped: bool = False,
) -> BuildReport:
    passed = sum(1 for item in checks if item.status == "pass")
    failed = sum(1 for item in checks if item.status == "fail")
    skipped = sum(1 for item in checks if item.status == "skip")
    source_inputs = await _current_source_inputs(ctx, service, name)
    return BuildReport(
        image=name,
        version=version,
        built_at=utcnow(),
        operation_id=ctx.op_id,
        duration_sec=round(time.monotonic() - started, 1),
        kit_tag=kit_tag,
        template=template,
        checks=checks,
        passed=passed,
        failed=failed,
        skipped=skipped,
        sandbox=sandbox,
        source_inputs=source_inputs,
        tool_overrides=dict(tool_overrides),
        template_skipped=template_skipped,
    )


async def _write_report(
    ctx: OperationContext, service: PipelineService, report: BuildReport
) -> None:
    await asyncio.to_thread(service.write_report, report)
    await ctx.log(f"build report written for image {report.image}")


__all__ = ["run_build", "run_check"]
