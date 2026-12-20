"""«Что если», подробности правила и профили управления: модели и коды (FR-NET-04, 09, 11, 12).

T-3.2.2 «Что если»: ``sbx policy check network|http --json [--sandbox ИМЯ] ЦЕЛЬ`` —
оценка тем же авторизатором демона, что применяет правила к песочнице; ответ
показывает результат, причину и идентификатор сработавшего правила (ссылка на
карточку правила). Проверка ничего не выполняет и состояния не меняет.

T-3.2.3 Подробности правила: ``sbx policy inspect <идентификатор> --json`` — полный
набор полей правила, включая команду удаления для изменяемых и причину
«только чтение» для остальных; расширенные правила (``resource_type: http`` —
метод, путь, параметры) видны и удаляются (FR-NET-12, часть 0.2).

T-3.2.5 Профили управления: ``sbx policy profile ls --json`` — профили удалённого
управления с пометкой источника; без удалённого управления список пуст.
"""

from __future__ import annotations

from typing import Literal, Protocol

from pydantic import Field

from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody

CheckKind = Literal["network", "http"]
CHECK_KINDS: tuple[str, ...] = ("network", "http")

CHECK_INVALID_CODE = "network.check_invalid"
CHECK_FAILED_CODE = "network.check_failed"
INSPECT_FAILED_CODE = "network.inspect_failed"
PROFILES_UNAVAILABLE_CODE = "network.profiles_unavailable"

#: Коды проверки запроса (400); правило не найдено — 404 (``network.rule_not_found``).
INSPECT_VALIDATION_CODES = frozenset({CHECK_INVALID_CODE})
INSPECT_NOT_FOUND_CODES = frozenset({"network.rule_not_found"})


class PolicyCheckBody(CamelModel):
    """Тело POST /network/check: что и в контексте какой песочницы проверить.

    ``target`` — имя хоста, ``host:port``, адрес или адрес URL; для ``http``
    обязателен URL, ``method`` по умолчанию ``GET``.
    """

    kind: CheckKind = "network"
    target: str = Field(min_length=1, max_length=2048)
    sandbox: str | None = Field(default=None, max_length=120)
    method: str | None = Field(default=None, max_length=16)
    protocol: Literal["tcp", "udp"] | None = None


class PolicyCheckView(CamelModel):
    """Результат проверки «что если»: разрешено ли, по какому правилу и почему."""

    kind: CheckKind
    allowed: bool
    action: str | None = None
    context: str | None = None
    deny_kind: str | None = None
    reason: str | None = None
    rule_id: str | None = None
    resource_type: str | None = None
    resource_value: str | None = None
    target: str
    method: str | None = None
    governance_active: bool | None = None


class RuleDetailView(CamelModel):
    """Подробности правила: все поля ``policy inspect`` и вывод источника как у списка."""

    id: str
    name: str | None = None
    policy_id: str | None = None
    policy_name: str | None = None
    scope: str | None = None
    applies_to: str | None = None
    resource_type: str | None = None
    decision: str | None = None
    resources: list[str] = Field(default_factory=list)
    origin: str | None = None
    layer: str | None = None
    status: str | None = None
    editable: bool = False
    sandbox_id: str | None = None
    source: str | None = None
    created_via: str | None = None
    actions: list[str] = Field(default_factory=list)
    remove_command: str | None = None
    note: str | None = None
    http_method: str | None = None
    http_path: str | None = None
    http_query: list[str] = Field(default_factory=list)


class ProfilePolicyView(CamelModel):
    """Политика в составе профиля управления с пометкой источника."""

    name: str
    origin: str | None = None
    layer: str | None = None
    decision: str | None = None
    resource_type: str | None = None


class PolicyProfileView(CamelModel):
    """Профиль управления: имя, выбран ли, можно ли менять, входящие политики."""

    name: str
    selected: bool = False
    editable: bool = False
    policies: list[ProfilePolicyView] = Field(default_factory=list)


class PolicyProfilesView(CamelModel):
    """Профили управления (FR-NET-11); без удалённого управления список пуст."""

    profiles: list[PolicyProfileView] = Field(default_factory=list)
    rules_unavailable: bool = False


class NetworkInspectControl(Protocol):
    """Стык службы проверки, подробностей и профилей."""

    def check(self, request: PolicyCheckBody) -> PolicyCheckView:
        """«Что если» (``policy check network|http --json``)."""

    def rule_detail(self, rule_id: str) -> RuleDetailView:
        """Подробности правила (``policy inspect --json``)."""

    def profiles(self) -> PolicyProfilesView:
        """Профили управления (``policy profile ls --json``)."""


class NetworkInspectService:
    """Служба проверки, подробностей и профилей; реализуется задачами T-3.2.2, T-3.2.3, T-3.2.5."""

    def __init__(self, *, client: SbxApi | None) -> None:
        self._client = client

    def check(self, request: PolicyCheckBody) -> PolicyCheckView:
        raise _pending("T-3.2.2 what-if")

    def rule_detail(self, rule_id: str) -> RuleDetailView:
        raise _pending("T-3.2.3 rule details")

    def profiles(self) -> PolicyProfilesView:
        raise _pending("T-3.2.5 profiles")


def _pending(task: str) -> CodeError:
    """Заглушка скелета контракта: реализация приходит задачей пакета 3.2."""
    return CodeError(ErrorBody(code="system.no_sbx", technical=f"{task} is not implemented yet"))


__all__ = [
    "CHECK_FAILED_CODE",
    "CHECK_INVALID_CODE",
    "CHECK_KINDS",
    "INSPECT_FAILED_CODE",
    "INSPECT_NOT_FOUND_CODES",
    "INSPECT_VALIDATION_CODES",
    "PROFILES_UNAVAILABLE_CODE",
    "CheckKind",
    "NetworkInspectControl",
    "NetworkInspectService",
    "PolicyCheckBody",
    "PolicyCheckView",
    "PolicyProfileView",
    "PolicyProfilesView",
    "ProfilePolicyView",
    "RuleDetailView",
]
