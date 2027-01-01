"""Ресурсы машины и занятость песочниц (T-3.14.13, FR-REG-13).

Служба для ``GET /api/v1/system/resources``: возможности машины (процессоры и
объём физической памяти из ``platform.machine``) и сумма по работающим
песочницам из ``sbx ls --format json`` — поля ``cpus`` и ``memory_mib``
(память в байтах: ``memory_mib * 1 МиБ``; строка ``memory`` — запасной путь,
если ``memory_mib`` нет). Остановленные песочницы в сумму не входят.

Без клиента ``sbx`` или при сбое списка ``used`` равен ``None``, а машина всё
равно читается: маршрут отвечает 200 и не падает. Суммируются известные поля:
песочница без ``cpus``/памяти в сумму полей не добавляет, но в
``sandboxes`` (число работающих) входит.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable

from sbx_studio.platform import machine
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxSummary
from sbx_studio.shared.models import CamelModel

_logger = logging.getLogger(__name__)

#: Байт в одном МиБ: ``memory_mib`` из ``sbx ls`` — мебибайты.
MIB_BYTES = 1024 * 1024

_MEMORY_RE = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*([kmgt]?)(?:i?b)?\s*$", re.IGNORECASE)
_UNIT_MULTIPLIERS: dict[str, int] = {
    "": 1,
    "k": 1024,
    "m": 1024**2,
    "g": 1024**3,
    "t": 1024**4,
}


class MachineResources(CamelModel):
    """Возможности машины: число процессоров и физическая память в байтах.

    ``memoryBytes`` — ``None``, если ОС не дала объём памяти; процессоры —
    число, 0 если неизвестно.
    """

    cpus: int
    memory_bytes: int | None = None


class UsedResources(CamelModel):
    """Сумма ресурсов работающих песочниц и их число."""

    cpus: int
    memory_bytes: int
    sandboxes: int


class SystemResources(CamelModel):
    """Ответ ``GET /api/v1/system/resources``: машина и занятость."""

    machine: MachineResources
    used: UsedResources | None = None


def parse_memory_bytes(text: str) -> int | None:
    """Строка размера памяти (``8192m``, ``4g``, ``512MiB``) в байтах; непонятно — `None`."""
    match = _MEMORY_RE.match(text)
    if match is None:
        return None
    value = float(match.group(1))
    unit = match.group(2).lower()
    if value < 0:
        return None
    return int(value * _UNIT_MULTIPLIERS[unit])


def _sandbox_memory_bytes(summary: SandboxSummary) -> int:
    """Память песочницы в байтах: ``memory_mib``, иначе разбор строки ``memory``."""
    if summary.memory_mib is not None:
        return max(0, summary.memory_mib) * MIB_BYTES
    if summary.memory:
        parsed = parse_memory_bytes(summary.memory)
        if parsed is not None:
            return parsed
    return 0


class ResourcesService:
    """Возможности машины и сумма по работающим песочницам."""

    def __init__(
        self,
        client: SbxApi | None,
        *,
        machine_cpus: Callable[[], int] | None = None,
        machine_memory: Callable[[], int | None] | None = None,
    ) -> None:
        self._client = client
        self._machine_cpus = machine_cpus if machine_cpus is not None else machine.cpu_count
        self._machine_memory = (
            machine_memory if machine_memory is not None else machine.total_memory_bytes
        )

    def resources(self) -> SystemResources:
        """Машина и занятость; сбой чтения списка песочниц оставляет ``used=None``."""
        return SystemResources(
            machine=MachineResources(
                cpus=max(0, self._machine_cpus()),
                memory_bytes=self._machine_memory(),
            ),
            used=self._used(),
        )

    def _used(self) -> UsedResources | None:
        client = self._client
        if client is None:
            return None
        try:
            summaries = client.list_sandboxes()
        except Exception as error:
            # CLI недоступен или ответил ошибкой: машина всё равно известна.
            _logger.warning(
                "resources usage unavailable: %s: %s",
                type(error).__name__,
                error,
            )
            return None
        running = [item for item in summaries if item.status == "running"]
        return UsedResources(
            cpus=sum(max(0, item.cpus or 0) for item in running),
            memory_bytes=sum(_sandbox_memory_bytes(item) for item in running),
            sandboxes=len(running),
        )


__all__ = [
    "MIB_BYTES",
    "MachineResources",
    "ResourcesService",
    "SystemResources",
    "UsedResources",
    "parse_memory_bytes",
]
