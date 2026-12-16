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
import contextlib
import threading
import time
from collections.abc import Callable
from functools import partial
from typing import TYPE_CHECKING, Any, cast

from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import ACTIVE_STATUSES, LogLevel, StepStatus
from sbx_studio.pipeline.models import BuildReport
from sbx_studio.platform.builder import BuilderState
from sbx_studio.render.render import KIT_CHECKS_NAME
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.build import CheckResult
from sbx_studio.sbx.models import TemplateImage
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


async def _checkpoint(ctx: OperationContext) -> None:
    """Точка отмены между этапами: движок даёт обработчику время на завершение."""
    if ctx.cancel.is_set():
        raise asyncio.CancelledError


class _LogBridge:
    """Мост строк вывода из потока бегунка в журнал операции через цикл событий."""

    def __init__(self, ctx: OperationContext, loop: asyncio.AbstractEventLoop) -> None:
        self._ctx = ctx
        self._loop = loop
        self._queue: asyncio.Queue[tuple[str, str] | None] = asyncio.Queue()
        self._closing = False
        self._task = loop.create_task(self._pump())

    @property
    def closed(self) -> bool:
        return self._closing

    def emit(self, stream: str, line: str) -> None:
        """Колбэк ``on_output``: вызывается из потока читателя процесса."""
        if self._closing:
            return
        # Цикл мог закрыться (остановка ядра) — строка никуда не идёт.
        with contextlib.suppress(RuntimeError):
            self._loop.call_soon_threadsafe(self._put, (stream, line))

    def _put(self, item: tuple[str, str] | None) -> None:
        self._queue.put_nowait(item)

    async def close(self) -> None:
        """Закрывает приём и дожидается записи всех уже пришедших строк."""
        if self._closing:
            return
        self._closing = True
        try:
            self._loop.call_soon_threadsafe(self._put, None)
        except RuntimeError:
            return
        await self._task

    async def _pump(self) -> None:
        while True:
            item = await self._queue.get()
            if item is None:
                return
            stream, line = item
            text = f"[stderr] {line}" if stream == "stderr" else line
            await self._ctx.log(text)


async def _close_quietly(bridge: _LogBridge) -> None:
    with contextlib.suppress(Exception, asyncio.CancelledError):
        await bridge.close()


async def _call[T](
    ctx: OperationContext,
    client: SbxApi,
    fn: Callable[..., T],
    *args: Any,
    **kwargs: Any,
) -> T:
    """Блокирующий вызов CLI в потоке с живым журналом и отменой.

    Задача вызова и ожидание ``ctx.cancel`` идут наперегонки. При отмене
    вызывается ``client.cancel_active`` (у ``build_kit`` своё событие отмены —
    вызов завершается сам), задача дожидается, ошибка ``sbx.cancelled``
    проглатывается и поднимается ``asyncio.CancelledError``.
    """
    loop = asyncio.get_running_loop()
    bridge = _LogBridge(ctx, loop)
    kwargs["on_output"] = bridge.emit
    worker: asyncio.Task[T] = asyncio.create_task(asyncio.to_thread(partial(fn, *args, **kwargs)))
    waiter: asyncio.Task[bool] = asyncio.create_task(ctx.cancel.wait())
    try:
        pending: set[asyncio.Future[Any]] = {worker, waiter}
        done, _ = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
        if worker in done:
            try:
                value = worker.result()
            except SbxError as error:
                await _close_quietly(bridge)
                if error.body.code == "sbx.cancelled" and ctx.cancel.is_set():
                    raise asyncio.CancelledError from error
                raise
            except BaseException:
                await _close_quietly(bridge)
                raise
            await bridge.close()
            if ctx.cancel.is_set():
                raise asyncio.CancelledError
            return value
        # Первой пришла отмена: завершаем дерево процессов и дожидаемся потока.
        await asyncio.to_thread(client.cancel_active)
        try:
            await worker
        except SbxError as error:
            if error.body.code != "sbx.cancelled":
                await _close_quietly(bridge)
                raise
        except BaseException:
            await _close_quietly(bridge)
            raise
        await bridge.close()
        raise asyncio.CancelledError
    finally:
        waiter.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await waiter
        if not bridge.closed:
            await _close_quietly(bridge)


async def _wait_for_render(ctx: OperationContext, service: PipelineService, name: str) -> None:
    """Ждёт активный рендер того же образа: иначе рендер и сборка пишут один кит."""
    engine = service._engine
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
    bridge = _LogBridge(ctx, loop)
    try:
        return await asyncio.to_thread(partial(builder.ensure, on_output=bridge.emit))
    finally:
        await _close_quietly(bridge)


async def run_build(ctx: OperationContext, service: PipelineService, name: str) -> None:
    """Обработчик `image.build`: от рендера до шаблона и отчёта."""
    started = time.monotonic()
    client = service.client
    if client is None:
        raise CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))
    image = service.ensure_image(name)
    version = image.version
    sandbox = service.sandbox_name(name, ctx.op_id)

    await _wait_for_render(ctx, service, name)
    await _checkpoint(ctx)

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
        await _checkpoint(ctx)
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

    await _checkpoint(ctx)
    await service.render.run_in_operation(ctx, name)
    await _checkpoint(ctx)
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
        await _checkpoint(ctx)
        ctx.step("build", _step_title("build"), StepStatus.RUNNING)
        env_extra = builder.builder_env() if builder is not None else None
        build_started = time.monotonic()
        cleanup_started = True
        await ctx.log(f"building image {name} in sandbox {sandbox}")
        outcome = await _call(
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

        await _checkpoint(ctx)
        script = await asyncio.to_thread(checks_path.read_text, encoding="utf-8")
        ctx.step("checks", _step_title("checks"), StepStatus.RUNNING)
        results = await _call(ctx, client, client.run_checks, sandbox, script)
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
                _make_report(
                    started=started,
                    ctx=ctx,
                    name=name,
                    version=version,
                    kit_tag=kit_tag,
                    template=None,
                    checks=results,
                    sandbox=sandbox,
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
        await _write_report(
            ctx,
            service,
            _make_report(
                started=started,
                ctx=ctx,
                name=name,
                version=version,
                kit_tag=kit_tag,
                template=None,
                checks=results,
                sandbox=sandbox,
            ),
        )

        await _checkpoint(ctx)
        ctx.step("template", _step_title("template"), StepStatus.RUNNING)
        try:
            await _call(ctx, client, client.stop_sandbox, sandbox)
            reference = await _call(ctx, client, client.template_save, sandbox, f"{name}:{version}")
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
            _make_report(
                started=started,
                ctx=ctx,
                name=name,
                version=version,
                kit_tag=kit_tag,
                template=reference,
                checks=results,
                sandbox=sandbox,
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


async def _kit_tag_by_digest(ctx: OperationContext, client: SbxApi, sandbox: str) -> str | None:
    """Тег кита по digest образа сборочной песочницы (сборка из кеша)."""
    try:
        info = await _call(ctx, client, client.inspect, sandbox)
        digest = info.image_digest
        if not digest:
            return None
        # Список list_templates настоящего клиента отфильтрован от служебных
        # образов сборщика; для поиска тега кита нужен полный список.
        raw_lister = getattr(client, "list_all_templates", None)
        if callable(raw_lister):
            lister = cast(Callable[..., list[TemplateImage]], raw_lister)
            templates = await _call(ctx, client, lister)
        else:
            templates = await _call(ctx, client, client.list_templates)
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


def _make_report(
    *,
    started: float,
    ctx: OperationContext,
    name: str,
    version: str,
    kit_tag: str | None,
    template: str | None,
    checks: list[CheckResult],
    sandbox: str,
) -> BuildReport:
    passed = sum(1 for item in checks if item.status == "pass")
    failed = sum(1 for item in checks if item.status == "fail")
    skipped = sum(1 for item in checks if item.status == "skip")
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
    )


async def _write_report(
    ctx: OperationContext, service: PipelineService, report: BuildReport
) -> None:
    await asyncio.to_thread(service.write_report, report)
    await ctx.log(f"build report written for image {report.image}")


__all__ = ["run_build"]
