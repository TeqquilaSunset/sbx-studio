"""Уровень журнала демона ``sbx``: модель и коды контракта (FR-DIA-11, T-3.6.4).

``sbx daemon log-level`` без аргументов печатает таблицу «CATEGORY LEVEL»
(категории ``general`` и ``proxy``); ``sbx daemon log-level set TARGET LEVEL``
меняет уровень категории или сразу всех (``all``). Изменение — операция
``system.log_level`` с журналом; действующий уровень виден в «Докторе» строкой
``log_level``.
"""

from __future__ import annotations

from sbx_studio.shared.models import CamelModel, UtcDateTime

#: Действующие уровни журнала демона по категориям.
GENERAL_CATEGORY = "general"
PROXY_CATEGORY = "proxy"

#: Цели команды ``daemon log-level set``: категория или все сразу.
LOG_LEVEL_TARGETS = ("proxy", "general", "all")

#: Проверка «Доктора»: уровни перечислены, ``debug`` — предупреждение.
HEALTH_DETAIL_CODE = "health.detail.log_level"
HEALTH_PROBLEM_CODE = "health.problem.log_level_debug"
HEALTH_SKIPPED_CODE = "health.detail.log_level_skipped"


class DaemonLogLevels(CamelModel):
    """Действующие уровни журнала демона; ``unknown`` — категория не прочитана."""

    checked_at: UtcDateTime
    general: str
    proxy: str


# --- коды контракта: переведены в словарях интерфейса -------------------------
UNAVAILABLE_CODE = "log_level.unavailable"
INVALID_CODE = "log_level.invalid"
FAILED_CODE = "log_level.failed"

#: Заголовки шагов операции ``system.log_level``.
LOG_LEVEL_STEP_CODES = ("step.log_level.command", "step.log_level.verify")

__all__ = [
    "FAILED_CODE",
    "GENERAL_CATEGORY",
    "HEALTH_DETAIL_CODE",
    "HEALTH_PROBLEM_CODE",
    "HEALTH_SKIPPED_CODE",
    "INVALID_CODE",
    "LOG_LEVEL_STEP_CODES",
    "LOG_LEVEL_TARGETS",
    "PROXY_CATEGORY",
    "UNAVAILABLE_CODE",
    "DaemonLogLevels",
]
