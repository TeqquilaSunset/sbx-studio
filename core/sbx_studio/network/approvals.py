"""Входящие разрешения: модели, коды и заглушка службы (FR-NET-08, T-3.2.1).

Запрос, который политика не разрешила и не запретила, демон ``sbx`` ставит на
ожидание ответа: ``sbx policy approval ls --json`` перечисляет такие запросы,
``inspect`` показывает подробности, ``respond <id> --option <вариант>`` отвечает.
Ответ — операция ``policy.approval`` (шаги ``respond`` → ``verify``); запрос,
вызвавший подтверждение, уже отклонён — разрешение действует на later запросы.

Форма элемента в JSON живьём не записана (проверка CH-07 открыта: нужен запрос
из песочницы, а на машине разработки такие команды запрещены; запись
``fixtures/sbx/policy-approval-ls.json`` — пустой список). Разбор толерантный —
по нескольким возможным именам полей; непонятный элемент даёт код
``network.approval_unparsable``, а не падение списка.
"""

from __future__ import annotations

from typing import Protocol

from pydantic import Field

from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import Operation
from sbx_studio.sbx.client import SbxApi
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody

#: Шаги операции ``policy.approval`` и коды заголовков шагов.
APPROVAL_STEPS: tuple[str, ...] = ("respond", "verify")
APPROVAL_STEP_TITLES: dict[str, str] = {
    "respond": "step.policy_approval.respond",
    "verify": "step.policy_approval.verify",
}
APPROVAL_TITLE_CODE = "op.policy.approval"

APPROVAL_NOT_FOUND_CODE = "network.approval_not_found"
APPROVAL_UNAVAILABLE_CODE = "network.approval_unavailable"
APPROVAL_UNPARSABLE_CODE = "network.approval_unparsable"
APPROVAL_OPTION_UNKNOWN_CODE = "network.approval_option_unknown"
APPROVAL_RESPOND_FAILED_CODE = "network.approval_respond_failed"
APPROVAL_EXPIRED_CODE = "network.approval_expired"

#: Коды проверки запроса (400); отсутствует — 404; уже отвечено — 409.
APPROVAL_VALIDATION_CODES = frozenset({APPROVAL_OPTION_UNKNOWN_CODE})
APPROVAL_NOT_FOUND_CODES = frozenset({APPROVAL_NOT_FOUND_CODE})
APPROVAL_CONFLICT_CODES = frozenset({APPROVAL_EXPIRED_CODE})


class ApprovalOption(CamelModel):
    """Вариант ответа: идентификатор для ``--option`` и подпись (``allow`` — «Разрешить»)."""

    id: str
    label: str


class ApprovalView(CamelModel):
    """Входящее разрешение в списке: песочница, адрес и варианты ответа."""

    id: str
    sandbox: str
    title: str
    detail: str
    options: list[ApprovalOption]


class ApprovalDetailView(ApprovalView):
    """Карточка разрешения (``policy approval inspect``): что именно спрашивают."""

    method: str | None = None
    path: str | None = None
    protocol: str | None = None
    resource_type: str | None = None
    reason: str | None = None
    created_at: str | None = None


class ApprovalRespondBody(CamelModel):
    """Тело POST /network/approvals/{id}/respond: выбранный вариант ответа."""

    option: str = Field(min_length=1, max_length=64)


class ApprovalsControl(Protocol):
    """Стык службы входящих разрешений."""

    def list(self) -> list[ApprovalView]:
        """Ожидающие ответа разрешения (``policy approval ls --json``)."""

    def detail(self, approval_id: str) -> ApprovalDetailView:
        """Карточка разрешения (``policy approval inspect --json``)."""

    def submit_respond(self, approval_id: str, option: str) -> Operation:
        """Операция ``policy.approval``: ответить вариантом ``option``."""


class ApprovalsService:
    """Служба входящих разрешений; реализуется задачей T-3.2.1."""

    def __init__(self, *, client: SbxApi | None, engine: OperationEngine) -> None:
        self._client = client
        self._engine = engine

    def list(self) -> list[ApprovalView]:
        raise _pending("T-3.2.1 approvals")

    def detail(self, approval_id: str) -> ApprovalDetailView:
        raise _pending("T-3.2.1 approvals")

    def submit_respond(self, approval_id: str, option: str) -> Operation:
        raise _pending("T-3.2.1 approvals")


def _pending(task: str) -> CodeError:
    """Заглушка скелета контракта: реализация приходит задачей пакета 3.2."""
    return CodeError(ErrorBody(code="system.no_sbx", technical=f"{task} is not implemented yet"))


__all__ = [
    "APPROVAL_CONFLICT_CODES",
    "APPROVAL_NOT_FOUND_CODE",
    "APPROVAL_NOT_FOUND_CODES",
    "APPROVAL_OPTION_UNKNOWN_CODE",
    "APPROVAL_RESPOND_FAILED_CODE",
    "APPROVAL_STEPS",
    "APPROVAL_STEP_TITLES",
    "APPROVAL_TITLE_CODE",
    "APPROVAL_UNAVAILABLE_CODE",
    "APPROVAL_UNPARSABLE_CODE",
    "APPROVAL_VALIDATION_CODES",
    "ApprovalDetailView",
    "ApprovalOption",
    "ApprovalRespondBody",
    "ApprovalView",
    "ApprovalsControl",
    "ApprovalsService",
]
