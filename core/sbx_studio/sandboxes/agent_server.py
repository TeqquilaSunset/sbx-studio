"""Перезапуск сервера агента OpenCode: остановка процесса, кик и готовность.

Способ проверен настоящей пробой 16.12.2026: ``pkill -u agent -f '[o]pencode
serve'`` без оболочки закрывает порт, затем ``sbx exec ИМЯ -- bash -lc true``
хук образа поднимает сервер заново. Ожидание готовности передаётся вызывающей
стороной (у разных операций своя проверка) и ограничено 60 секундами.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import LogLevel
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.problems import CodeError, ErrorBody

#: Предел ожидания готовности сервера агента после перезапуска.
AGENT_READY_TIMEOUT_S = 60.0

WakeCallback = Callable[[], Awaitable[Any] | Any]
WaitReadyCallback = Callable[[], Awaitable[Any] | Any]


async def _call(callback: Callable[[], Awaitable[Any] | Any]) -> Any:
    result = callback()
    if isinstance(result, Awaitable):
        return await result
    return result


async def restart_agent_server(
    ctx: OperationContext,
    client: SbxApi,
    sandbox: str,
    wake: WakeCallback,
    wait_ready: WaitReadyCallback,
    *,
    address: str | None = None,
) -> None:
    """Останавливает сервер агента, поднимает его вызовом оболочки и ждёт готовности.

    ``wake`` - функция вызова оболочки входа (хук образа запускает сервер),
    ``wait_ready`` - функция ожидания готовности; её выполнение ограничено
    таймаутом ``AGENT_READY_TIMEOUT_S``. ``address`` — адрес сервера, если
    вызывающая сторона его знает: ошибка готовности называет и песочницу, и
    адрес (``null``, если адрес не известен).
    """
    await checkpoint(ctx)
    await ctx.log(f"stopping agent server in sandbox {sandbox}")
    await call_cli(ctx, client, client.stop_agent_server, sandbox)
    await checkpoint(ctx)
    await ctx.log(f"starting agent server in sandbox {sandbox}")
    await _call(wake)
    await checkpoint(ctx)
    try:
        async with asyncio.timeout(AGENT_READY_TIMEOUT_S):
            await _call(wait_ready)
    except TimeoutError as error:
        await ctx.log(
            f"agent server in sandbox {sandbox} did not become ready "
            f"within {AGENT_READY_TIMEOUT_S:.0f} s",
            level=LogLevel.ERROR,
        )
        raise CodeError(
            ErrorBody(
                code="launch.server_not_ready",
                params={"sandbox": sandbox, "address": address},
                hints=["launch.hint.service_status"],
                technical=(
                    f"agent server in sandbox {sandbox} is not ready after "
                    f"{AGENT_READY_TIMEOUT_S:.0f} s"
                ),
            )
        ) from error


__all__ = ["AGENT_READY_TIMEOUT_S", "restart_agent_server"]
