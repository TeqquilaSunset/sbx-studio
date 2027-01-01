"""Состояние мастера первого запуска: шаги, переходы, хранение в настройках.

Состояние лежит в ``settings.onboarding`` (JSON, версия 1; 5.4):
``{ started, completed, completedAt, steps: { id: { status, at } } }``.
Полный состав шагов — объединение режимов (``ONBOARDING_STEPS``); по нему
читается и пишется состояние, поэтому переключение режима не теряет статусы.
Порядок мастера задаёт режим (``steps_for_mode``): полный — прежние десять
шагов (SC-23), сотрудника — пять шагов (FR-ONB-12). Отсутствующие поля
читаются как значения по умолчанию (мастер не начат, все шаги ``pending``).
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal, cast

from pydantic import Field, JsonValue

from sbx_studio.shared.models import CamelModel, format_utc, utcnow
from sbx_studio.store.settings import Settings, SettingsStore

#: Полный состав шагов мастера — объединение полного режима и режима
#: сотрудника (SC-23, FR-ONB-01..12). `store` (FR-ONB-12) стоит после `login`;
#: по этому перечню читается и хранится состояние шагов в настройках.
ONBOARDING_STEPS: tuple[str, ...] = (
    "sbx",
    "install",
    "login",
    "store",
    "ssh",
    "policy",
    "telemetry",
    "library",
    "image",
    "key",
    "profile",
)

#: Шаги режима сотрудника (FR-ONB-12): sbx и установка, вход в Docker,
#: подключение хранилища и ключ модели; «готово» — экран завершения, не шаг.
EMPLOYEE_ONBOARDING_STEPS: tuple[str, ...] = (
    "sbx",
    "install",
    "login",
    "store",
    "key",
)

#: Шаги полного режима: прежние десять шагов (SC-23), без шага `store`.
FULL_ONBOARDING_STEPS: tuple[str, ...] = tuple(step for step in ONBOARDING_STEPS if step != "store")


def steps_for_mode(simple_interface: bool) -> tuple[str, ...]:
    """Состав шагов мастера по режиму интерфейса (FR-ONB-12, FR-APP-11)."""
    return EMPLOYEE_ONBOARDING_STEPS if simple_interface else FULL_ONBOARDING_STEPS


StepStatus = Literal["pending", "done", "skipped"]
STEP_STATUSES: frozenset[str] = frozenset({"pending", "done", "skipped"})


class StepState(CamelModel):
    """Статус одного шага и момент его изменения."""

    status: StepStatus = "pending"
    at: str | None = None


class OnboardingState(CamelModel):
    """Состояние мастера: флаги запуска и завершения плюс статусы шагов."""

    started: bool = False
    completed: bool = False
    completed_at: str | None = None
    steps: dict[str, StepState] = Field(default_factory=dict)


def empty_state() -> OnboardingState:
    """Мастер не начат: все шаги ``pending``, флаги сброшены."""
    return OnboardingState(steps={step: StepState() for step in ONBOARDING_STEPS})


def parse_state(raw: object) -> OnboardingState:
    """Читает состояние из настроек терпимо: отсутствующие поля — умолчания."""
    state = empty_state()
    if not isinstance(raw, dict):
        return state
    started = raw.get("started")
    completed = raw.get("completed")
    completed_at = raw.get("completedAt")
    state.started = started is True
    state.completed = completed is True
    state.completed_at = completed_at if isinstance(completed_at, str) else None
    raw_steps = raw.get("steps")
    if not isinstance(raw_steps, dict):
        return state
    for step in ONBOARDING_STEPS:
        item = raw_steps.get(step)
        if not isinstance(item, dict):
            continue
        status = item.get("status")
        at = item.get("at")
        state.steps[step] = StepState(
            status=cast(StepStatus, status) if status in STEP_STATUSES else "pending",
            at=at if isinstance(at, str) else None,
        )
    return state


def state_to_settings(state: OnboardingState) -> dict[str, JsonValue]:
    """Состояние в виде словаря для поля ``settings.onboarding`` (camelCase)."""
    data = state.model_dump(mode="json", by_alias=True)
    return cast(dict[str, JsonValue], data)


def next_step(state: OnboardingState, steps: tuple[str, ...] = ONBOARDING_STEPS) -> str | None:
    """Первый шаг в статусе ``pending`` по переданному составу; завершён — ``None``."""
    if state.completed:
        return None
    for step in steps:
        item = state.steps.get(step)
        if item is None or item.status == "pending":
            return step
    return None


def is_empty_state(raw: object) -> bool:
    """Пустое состояние: мастер ещё никто не начинал и не завершал."""
    if not isinstance(raw, dict) or not raw:
        return True
    state = parse_state(raw)
    if state.started or state.completed or state.completed_at is not None:
        return False
    return all(step.status == "pending" and step.at is None for step in state.steps.values())


def mark_demo_completed(settings: SettingsStore, *, now: datetime | None = None) -> bool:
    """В демо-режиме мастер не открывается сам: пустое состояние — завершённое.

    Возвращает истину, если состояние изменено; уже непустое не трогается.
    """
    changed: list[bool] = []

    def mutate(data: Settings) -> None:
        if not is_empty_state(data.onboarding):
            changed.append(False)
            return
        current = parse_state(data.onboarding)
        moment = format_utc((now or utcnow()).astimezone(UTC))
        current.started = True
        current.completed = True
        current.completed_at = moment
        data.onboarding = state_to_settings(current)
        changed.append(True)

    settings.update(mutate)
    return changed[0]


__all__ = [
    "EMPLOYEE_ONBOARDING_STEPS",
    "FULL_ONBOARDING_STEPS",
    "ONBOARDING_STEPS",
    "STEP_STATUSES",
    "OnboardingState",
    "StepState",
    "StepStatus",
    "empty_state",
    "is_empty_state",
    "mark_demo_completed",
    "next_step",
    "parse_state",
    "state_to_settings",
    "steps_for_mode",
]
