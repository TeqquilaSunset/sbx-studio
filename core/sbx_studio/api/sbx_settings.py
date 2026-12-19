"""Настройки `sbx` и проверка пути к реестру (FR-SET-01…05; T-3.6.9, T-3.6.10, T-3.6.11).

`router` — таблица настроек: чтение, изменение и сброс операциями `settings.apply`
и `settings.unset` (202). `registry_router` — проба сетевого пути к реестру,
той же, что строка «Доктора». Протокол `SbxSettingsControl` — стык с пакетом
diagnostics: службу заводит корень композиции (`app/state.py`, `sbx_settings`).
"""

from __future__ import annotations

import asyncio
from typing import Any, Protocol, cast

from fastapi import APIRouter, Path
from pydantic import JsonValue

from sbx_studio.api.deps import StateDep
from sbx_studio.api.errors import ApiError, from_service
from sbx_studio.diagnostics.sbx_settings import (
    LOCKED_CODE,
    MASKED_VALUE_CODE,
    NO_OVERRIDE_CODE,
    TYPE_MISMATCH_CODE,
    UNKNOWN_KEY_CODE,
    RegistryPath,
    SbxSettingsTable,
    SbxSettingValue,
)
from sbx_studio.ops.models import Operation
from sbx_studio.shared.problems import CodeError

router = APIRouter(prefix="/sbx", tags=["sbx-settings"])
registry_router = APIRouter(prefix="/system", tags=["sbx-settings"])

#: Коды службы, означающие неверный запрос; остальные — 503.
_VALIDATION = frozenset(
    {UNKNOWN_KEY_CODE, LOCKED_CODE, TYPE_MISMATCH_CODE, MASKED_VALUE_CODE, NO_OVERRIDE_CODE}
)

#: Ключ настройки: точечный путь `sbx` (`proxy.daemon`), без пробелов и разделителей.
_KEY_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$"


class SbxSettingsControl(Protocol):
    """Стык службы настроек `sbx` и пробы пути к реестру."""

    def table(self) -> SbxSettingsTable: ...

    async def submit_set(self, key: str, value: JsonValue) -> Operation:
        """Операция `settings.apply`: изменить значение с контролем типа."""

    async def submit_unset(self, key: str) -> Operation:
        """Операция `settings.unset`: снять переопределение."""

    async def registry_path(self) -> RegistryPath:
        """Проба пути к реестру: 401 — здоров, 5xx — прокси или канал, таймаут — сеть."""


def _control(state: Any) -> SbxSettingsControl:
    control = state.sbx_settings
    if control is None:
        raise ApiError(503, "system.no_sbx", technical="sbx settings service is unavailable")
    return cast(SbxSettingsControl, control)


@router.get("/settings", response_model=SbxSettingsTable)
async def read_sbx_settings(state: StateDep) -> SbxSettingsTable:
    """Таблица настроек `sbx`; демон не работает — 503 `daemon.not_running` (без автозапуска)."""
    try:
        return await asyncio.to_thread(_control(state).table)
    except CodeError as error:
        raise from_service(error) from error


@router.post("/settings/{key}", status_code=202, response_model=Operation)
async def set_sbx_setting(
    body: SbxSettingValue,
    state: StateDep,
    key: str = Path(pattern=_KEY_PATTERN),
) -> Operation:
    """Операция `settings.apply`; несоответствие типа, маска в значении — 400."""
    try:
        # Проверки подачи читают CLI в потоке внутри службы; подача — из цикла.
        return await _control(state).submit_set(key, body.value)
    except CodeError as error:
        raise from_service(error, validation=_VALIDATION) from error


@router.delete("/settings/{key}", status_code=202, response_model=Operation)
async def unset_sbx_setting(state: StateDep, key: str = Path(pattern=_KEY_PATTERN)) -> Operation:
    """Операция `settings.unset`; переопределения нет — 400 `sbx_setting.no_override`."""
    try:
        return await _control(state).submit_unset(key)
    except CodeError as error:
        raise from_service(error, validation=_VALIDATION) from error


@registry_router.post("/registry-path", response_model=RegistryPath)
async def check_registry_path(state: StateDep) -> RegistryPath:
    """Проба сетевого пути к реестру; в демо-режиме — 503 `registry_path.demo`."""
    try:
        return await _control(state).registry_path()
    except CodeError as error:
        raise from_service(error) from error


__all__ = ["SbxSettingsControl", "registry_router", "router"]
