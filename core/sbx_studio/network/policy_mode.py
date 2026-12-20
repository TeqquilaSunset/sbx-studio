"""Смена режима глобальной политики и немедленное применение: модели и коды (FR-NET-10, T-3.2.4).

Смена режима — операция ``policy.init`` (шаги ``check`` → ``reset`` → ``wait`` →
``init`` → ``verify``, те же, что у ``policy.apply`` мастера; заголовки шагов — свои,
с именем режима): инициализировать поверх уже инициализированной политики
CLI отказывается (камень 61), поэтому режим меняется через сброс. Сброс удаляет
локальные правила, останавливает демона вместе с работающими песочницами и
перезапускает его; после готовности демона политика инициализируется выбранным
режимом. Смена на «разрешено всё» — третий класс опасности: подтверждение
(перечень последствий с живыми фактами, ввод слова) на стороне интерфейса.

Немедленное применение — операция ``policy.refresh`` (шаги ``command`` →
``verify``): ``sbx policy refresh`` заставляет демона сразу получить и применить
правила удалённого управления; действует на новые соединения, демон не
перезапускает.
"""

from __future__ import annotations

from typing import Literal, Protocol

from pydantic import Field

from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import Operation
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody

PolicyMode = Literal["allow-all", "balanced", "deny-all"]
POLICY_MODES: tuple[str, ...] = ("allow-all", "balanced", "deny-all")

#: Шаги операций ``policy.init`` и ``policy.refresh`` и коды заголовков шагов.
MODE_STEPS: tuple[str, ...] = ("check", "reset", "wait", "init", "verify")
MODE_STEP_TITLES: dict[str, str] = {
    "check": "step.policy_mode.check",
    "reset": "step.policy_mode.reset",
    "wait": "step.policy_mode.wait",
    "init": "step.policy_mode.init",
    "verify": "step.policy_mode.verify",
}
MODE_TITLE_CODE = "op.policy.init"

REFRESH_STEPS: tuple[str, ...] = ("command", "verify")
REFRESH_STEP_TITLES: dict[str, str] = {
    "command": "step.policy_refresh.command",
    "verify": "step.policy_refresh.verify",
}
REFRESH_TITLE_CODE = "op.policy.refresh"

MODE_INVALID_CODE = "network.policy_mode_invalid"
DAEMON_NOT_READY_CODE = "network.daemon_not_ready"
POLICY_RESET_FAILED_CODE = "network.policy_reset_failed"
POLICY_INIT_FAILED_CODE = "network.policy_init_failed"
POLICY_REFRESH_FAILED_CODE = "network.policy_refresh_failed"

#: Ожидание готовности демона после сброса политики (камень 61: до 60 секунд).
DAEMON_READY_TIMEOUT_S = 60.0

#: Коды проверки запроса (400); остальные — 503.
POLICY_VALIDATION_CODES = frozenset({MODE_INVALID_CODE})


class PolicyModeBody(CamelModel):
    """Тело POST /network/policy/mode: новый режим глобальной политики."""

    mode: PolicyMode = Field(max_length=32)


class GlobalPolicyControl(Protocol):
    """Стык службы глобальной политики."""

    def submit_mode(self, mode: str) -> Operation:
        """Операция ``policy.init``: сменить режим глобальной политики через сброс."""

    def submit_refresh(self) -> Operation:
        """Операция ``policy.refresh``: применить правила удалённого управления сразу."""


class GlobalPolicyService:
    """Служба смены режима и применения; реализуется задачей T-3.2.4."""

    def __init__(self, *, client: SbxApi | None, engine: OperationEngine) -> None:
        self._client = client
        self._engine = engine

    def submit_mode(self, mode: str) -> Operation:
        raise _pending("T-3.2.4 policy mode")

    def submit_refresh(self) -> Operation:
        raise _pending("T-3.2.4 policy refresh")


def _pending(task: str) -> CodeError:
    """Заглушка скелета контракта: реализация приходит задачей пакета 3.2."""
    return CodeError(ErrorBody(code="system.no_sbx", technical=f"{task} is not implemented yet"))


__all__ = [
    "DAEMON_NOT_READY_CODE",
    "DAEMON_READY_TIMEOUT_S",
    "MODE_INVALID_CODE",
    "MODE_STEPS",
    "MODE_STEP_TITLES",
    "MODE_TITLE_CODE",
    "POLICY_INIT_FAILED_CODE",
    "POLICY_MODES",
    "POLICY_REFRESH_FAILED_CODE",
    "POLICY_RESET_FAILED_CODE",
    "POLICY_VALIDATION_CODES",
    "REFRESH_STEPS",
    "REFRESH_STEP_TITLES",
    "REFRESH_TITLE_CODE",
    "GlobalPolicyControl",
    "GlobalPolicyService",
    "PolicyMode",
    "PolicyModeBody",
]
