"""Общие помощники обработчиков операций: вызов CLI с журналом, отменой и мост.

Блокирующие вызовы CLI идут в потоке; параллельно ждётся ``ctx.cancel``.
Строки вывода команды поступают в журнал операции по ходу команды через
``asyncio.Queue`` и ``call_soon_threadsafe``. Модуль вынесен из конвейера
сборки, чтобы им пользовались и обработчики раздачи шаблонов без импорта
приватных имён.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable
from functools import partial
from typing import Any

from sbx_studio.ops.engine import OperationContext
from sbx_studio.platform.processes import OutputCallback
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.parsers import SbxError


def without_output[T](call: Callable[[], T]) -> Callable[..., T]:
    """Адаптер вызова без ``on_output`` для общего ``call_cli``."""

    def invoke(*, on_output: OutputCallback | None = None) -> T:
        del on_output
        return call()

    return invoke


async def checkpoint(ctx: OperationContext) -> None:
    """Точка отмены между этапами: движок даёт обработчику время на завершение."""
    if ctx.cancel.is_set():
        raise asyncio.CancelledError


class LogBridge:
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
        # Цикл мог закрыться (остановка ядра) - строка никуда не идёт.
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


async def close_quietly(bridge: LogBridge) -> None:
    with contextlib.suppress(Exception, asyncio.CancelledError):
        await bridge.close()


async def call_cli[T](
    ctx: OperationContext,
    client: SbxApi,
    fn: Callable[..., T],
    *args: Any,
    **kwargs: Any,
) -> T:
    """Блокирующий вызов CLI в потоке с живым журналом и отменой.

    Задача вызова и ожидание ``ctx.cancel`` идут наперегонки. При отмене
    вызывается ``client.cancel_active`` (у ``build_kit`` своё событие отмены -
    вызов завершается сам), задача дожидается, ошибка ``sbx.cancelled``
    проглатывается и поднимается ``asyncio.CancelledError``.
    """
    loop = asyncio.get_running_loop()
    bridge = LogBridge(ctx, loop)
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
                await close_quietly(bridge)
                if error.body.code == "sbx.cancelled" and ctx.cancel.is_set():
                    raise asyncio.CancelledError from error
                raise
            except BaseException:
                await close_quietly(bridge)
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
                await close_quietly(bridge)
                raise
        except BaseException:
            await close_quietly(bridge)
            raise
        await bridge.close()
        raise asyncio.CancelledError
    finally:
        waiter.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await waiter
        if not bridge.closed:
            await close_quietly(bridge)


__all__ = ["LogBridge", "call_cli", "checkpoint", "close_quietly", "without_output"]
