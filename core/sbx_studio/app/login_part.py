"""Часть композиции «Вход в Docker» (FR-ONB-04, 10.5.5): служба, маршруты, остановка.

Собирает службу входа (`diagnostics.login`) с источником ``sbx login`` в
псевдотерминале или демо-проигрывателем транскрипта, её маршруты и точки
жизненного цикла для корня композиции. Остановка ядра закрывает активную
сессию: процесс псевдотерминала завершается, сирот не остаётся.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass

from fastapi import APIRouter

from sbx_studio.api.login import build_login_router
from sbx_studio.app.state import AppState
from sbx_studio.diagnostics.login import LoginService
from sbx_studio.sbx.client import SbxApi, SbxClient
from sbx_studio.sbx.interactive import DemoPtySource, LoginSource, SbxLoginSource
from sbx_studio.sbx.models import DiagnoseReport
from sbx_studio.shared.text import Params

#: Публикация события в шину ядра: конверт собирает шина, возврат не нужен.
Publish = Callable[[str, Params], object]


@dataclass
class LoginPart:
    """Служба входа, её маршруты и точки жизненного цикла для корня композиции."""

    service: LoginService
    router: APIRouter

    async def startup(self) -> None:
        """Подготовка на старте ядра: активных сессий нет, запускать нечего."""
        return None

    async def shutdown(self) -> None:
        """Остановка ядра: активная сессия закрывается в потоке, чтобы не держать цикл."""
        await asyncio.to_thread(self.service.shutdown)


def build_login_part(state: AppState, *, publish: Publish, client: SbxApi | None) -> LoginPart:
    """Собирает службу входа и её маршруты; в демо настоящий ``sbx`` не запускается."""
    source: LoginSource
    if state.demo:
        source = DemoPtySource()
    elif isinstance(client, SbxClient):
        source = SbxLoginSource(executable=client.prefix())
    else:
        source = SbxLoginSource()
    service = LoginService(
        source=source,
        diagnose=_diagnose_callable(client),
        scrubber=state.scrubber,
        publish=publish,
    )
    return LoginPart(service=service, router=build_login_router(service))


def _diagnose_callable(client: SbxApi | None) -> Callable[[], DiagnoseReport]:
    """Проверка результата входа по ``sbx diagnose``; без клиента — честный сбой."""
    if client is None:

        def unavailable() -> DiagnoseReport:
            raise RuntimeError("sbx client is unavailable: cannot run sbx diagnose")

        return unavailable
    return lambda: client.diagnose()
