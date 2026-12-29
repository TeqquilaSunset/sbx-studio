"""Модель операции — контракт между двигателем, API и интерфейсом (разделы 10.6 и 10.9)."""

from __future__ import annotations

from enum import StrEnum
from uuid import uuid4

from pydantic import Field

from sbx_studio.shared.models import CamelModel, UtcDateTime
from sbx_studio.shared.problems import ErrorBody
from sbx_studio.shared.text import Localized, Params


class OperationStatus(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    CANCELLING = "cancelling"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    INTERRUPTED = "interrupted"


ACTIVE_STATUSES: frozenset[OperationStatus] = frozenset(
    {OperationStatus.QUEUED, OperationStatus.RUNNING, OperationStatus.CANCELLING}
)
TERMINAL_STATUSES: frozenset[OperationStatus] = frozenset(
    {OperationStatus.SUCCEEDED, OperationStatus.FAILED, OperationStatus.INTERRUPTED}
)


class StepStatus(StrEnum):
    PENDING = "pending"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    SKIPPED = "skipped"


class LogLevel(StrEnum):
    DEBUG = "debug"
    INFO = "info"
    WARNING = "warning"
    ERROR = "error"


class OperationStep(CamelModel):
    """Шаг операции; `detail` — код и параметры для текста в интерфейсе."""

    id: str
    title: Localized
    status: StepStatus = StepStatus.PENDING
    detail: Params = Field(default_factory=dict)
    started_at: UtcDateTime | None = None
    finished_at: UtcDateTime | None = None


class Progress(CamelModel):
    """Числа прогресса; `rate` — единиц в секунду."""

    done: int | None = None
    total: int | None = None
    unit: str | None = None
    rate: float | None = None


class Operation(CamelModel):
    """Объект операции: то, что интерфейс получает списком и по событиям."""

    id: str
    type: str
    status: OperationStatus
    title: Localized
    object: str | None = None
    # Параметры для повтора (JSON без секретов); None — операцию повторять нельзя.
    params: Params | None = None
    queue_class: str | None = None
    created_at: UtcDateTime
    started_at: UtcDateTime | None = None
    finished_at: UtcDateTime | None = None
    steps: list[OperationStep] = Field(default_factory=list)
    progress: Progress | None = None
    cancellable: bool = False
    log_size: int = 0
    log_lines: int = 0
    error: ErrorBody | None = None


class OperationListResponse(CamelModel):
    """Ответ списка операций: новые сверху и число нечитаемых записей истории."""

    items: list[Operation]
    unreadable: int


class LogLine(CamelModel):
    """Строка журнала операции; `line` — номер с единицы."""

    line: int
    ts: UtcDateTime
    stream: str = "stdout"
    level: LogLevel = LogLevel.INFO
    text: str


class LogPage(CamelModel):
    """Страница журнала: `next` — с какой строки читать дальше, `0`, когда конец."""

    lines: list[LogLine]
    next: int


class EventEnvelope(CamelModel):
    """Сообщение WebSocket: общий конверт событий (раздел 10.6.5)."""

    seq: int
    ts: UtcDateTime
    kind: str
    op: str | None = None
    data: Params = Field(default_factory=dict)


def new_operation_id() -> str:
    return "op_" + uuid4().hex
