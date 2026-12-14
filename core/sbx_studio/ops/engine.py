"""Двигатель операций: состояния, контекст обработчика, очередь, отмена (10.6).

Состояния (10.6.1): `queued → running → succeeded | failed`; при отмене `cancelling → interrupted`.
Отмена из очереди — сразу `interrupted`. Обработчику даётся до `cancel_grace` секунд
на завершение после взведения `ctx.cancel`, затем задача снимается (NFR-REL-01).
Ошибка обработчика даёт `failed`: тело из `CodeError` либо код `op.failed`
с техническим текстом, пропущенным через фильтр сокрытия.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Protocol, cast

from pydantic import JsonValue

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs, OperationLogWriter
from sbx_studio.ops.models import (
    ACTIVE_STATUSES,
    LogLevel,
    Operation,
    OperationStatus,
    OperationStep,
    Progress,
    StepStatus,
    new_operation_id,
)
from sbx_studio.ops.types import OperationTypeRegistry, default_registry
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized, Params

CANCEL_GRACE = 5.0  # сколько секунд обработчик может завершаться после отмены (10.6.6)
QUEUED_STEP_ID = "queued"  # идентификатор шага-пояснения ожидания в очереди

_CANCELLED_ERROR = ErrorBody(code="op.cancelled")
_TERMINAL_STEPS = frozenset({StepStatus.SUCCEEDED, StepStatus.FAILED, StepStatus.SKIPPED})


class OperationHandler(Protocol):
    """Обработчик операции — сопрограмма, получающая OperationContext (10.6.2)."""

    def __call__(self, ctx: OperationContext) -> Awaitable[None]: ...


class OperationContext:
    """Контекст обработчика: шаги, журнал, прогресс, отмена, секреты (10.6.2)."""

    def __init__(self, engine: OperationEngine, runtime: _Runtime) -> None:
        self._engine = engine
        self._runtime = runtime
        self.op_id: str = runtime.op.id
        self.cancel: asyncio.Event = runtime.cancel_event

    def step(
        self,
        id: str,  # noqa: A002 — имя параметра зафиксировано контрактом 10.6.2
        title: Localized,
        status: StepStatus = StepStatus.RUNNING,
        detail: Params | None = None,
    ) -> None:
        """Объявляет шаг до начала этапа; повторный вызов закрывает его succeeded/failed/skipped."""
        self._engine._update_step(self._runtime, id, title, status, detail)

    async def log(self, text: str, level: LogLevel = LogLevel.INFO, stream: str = "stdout") -> None:
        """Пишет строку в журнал операции и в событие; сокрытие — до записи и раздачи."""
        await self._engine._write_log(self._runtime, text, level, stream)

    def progress(
        self,
        done: int,
        total: int | None = None,
        unit: str | None = None,
        rate: float | None = None,
    ) -> None:
        """Обновляет числа прогресса операции."""
        self._engine._update_progress(self._runtime, done, total, unit, rate)

    def secret(self, value: str) -> None:
        """Регистрирует значение в фильтре сокрытия на время операции."""
        self._engine._register_secret(self._runtime, value)


class _Runtime:
    """Служебное состояние операции внутри двигателя."""

    def __init__(self, op: Operation, handler: OperationHandler) -> None:
        self.op = op
        self.handler = handler
        self.cancel_event = asyncio.Event()
        self.task: asyncio.Task[None] | None = None
        self.watcher: asyncio.Task[None] | None = None
        self.writer: OperationLogWriter | None = None
        self.secrets: list[str] = []


class OperationEngine:
    """Владеет операциями: очередь с классами параллельности, статусы, отмена, история."""

    def __init__(
        self,
        bus: EventBus,
        logs: OperationLogs,
        history: OperationHistory,
        scrubber: SecretScrubber,
        *,
        cancel_grace: float = CANCEL_GRACE,
        types: OperationTypeRegistry | None = None,
        clock: Callable[[], datetime] = utcnow,
    ) -> None:
        self._bus = bus
        self._logs = logs
        self._history = history
        self._scrubber = scrubber
        self._cancel_grace = cancel_grace
        self._types = types if types is not None else default_registry()
        self._clock = clock
        self._ops: dict[str, _Runtime] = {}
        self._order: list[str] = []  # порядок подачи; список выдаётся новыми сверху
        self._slots: dict[str, str] = {}  # класс параллельности -> идентификатор операции
        self._archived: dict[str, Operation] = {}

    # ——— подача и запросы ———————————————————————————————————————————————

    def submit(
        self,
        handler: OperationHandler,
        *,
        type: str,  # noqa: A002 — имя параметра зафиксировано контрактом
        title: Localized,
        object: str | None = None,  # noqa: A002
        queue_class: str | None = None,
        cancellable: bool = True,
    ) -> Operation:
        """Ставит операцию в очередь; класс параллельности по умолчанию — из реестра типов."""
        operation_type = self._types.get(type)
        if operation_type is None:
            raise CodeError(
                ErrorBody(
                    code="operation.unknown_type",
                    params={"type": type},
                    technical=f"unknown operation type: {type}",
                )
            )
        resolved_class = (
            queue_class if queue_class is not None else operation_type.queue_for(object)
        )
        op = Operation(
            id=new_operation_id(),
            type=type,
            status=OperationStatus.QUEUED,
            title=title,
            object=object,
            queue_class=resolved_class,
            created_at=self._clock(),
            cancellable=cancellable and operation_type.cancellable,
        )
        runtime = _Runtime(op, handler)
        self._ops[op.id] = runtime
        self._order.append(op.id)
        self._publish_op(op)
        self._schedule()
        return op

    def get(self, op_id: str) -> Operation | None:
        runtime = self._ops.get(op_id)
        if runtime is not None:
            return runtime.op
        return self._archived.get(op_id)

    @property
    def logs(self) -> OperationLogs:
        """Каталог журналов: API читает журнал операции через него."""
        return self._logs

    @property
    def history(self) -> OperationHistory:
        """История операций: корень композиции запускает очистку по таймеру."""
        return self._history

    @property
    def bus(self) -> EventBus:
        """Шина событий: на неё же подписываются службы ядра."""
        return self._bus

    @property
    def scrubber(self) -> SecretScrubber:
        """Фильтр сокрытия: один на ядро, операции регистрируют в нём свои значения."""
        return self._scrubber

    def list(self, limit: int = 50, status: OperationStatus | None = None) -> list[Operation]:
        """Список операций, новые сверху; живые операции и восстановленные из истории."""
        operations = [self._ops[op_id].op for op_id in reversed(self._order)]
        operations.extend(self._archived.values())
        operations.sort(key=lambda op: op.created_at, reverse=True)
        if status is not None:
            operations = [op for op in operations if op.status == status]
        return operations[: max(limit, 0)]

    def restore(self) -> None:
        """При старте ядра: незавершённые операции из истории помечаются «прервано» (10.6.6)."""
        for op in self._history.recover():
            self._archived.setdefault(op.id, op)

    # ——— отмена —————————————————————————————————————————————————————————

    def cancel(self, op_id: str) -> Operation | None:
        """Отменяет операцию; `None` — операция неизвестна или её отменить нельзя."""
        runtime = self._ops.get(op_id)
        if runtime is None:
            return None
        op = runtime.op
        if op.status not in (OperationStatus.QUEUED, OperationStatus.RUNNING):
            return None
        if not op.cancellable:
            return None
        if op.status is OperationStatus.QUEUED:
            # Из очереди отменять нечего: сразу «прервано» с причиной «отменено».
            self._finalize_state(runtime, OperationStatus.INTERRUPTED, _CANCELLED_ERROR)
            self._schedule()
            return op
        op.status = OperationStatus.CANCELLING
        op.cancellable = False
        runtime.cancel_event.set()
        self._publish_op(op)
        if runtime.watcher is None:
            runtime.watcher = asyncio.get_running_loop().create_task(self._watch(runtime))
        return op

    def cancel_all(self) -> None:
        """Отменяет все активные операции — вызывается при выходе ядра (10.6.6)."""
        for op_id in list(self._ops):
            op = self._ops[op_id].op
            if op.status in (OperationStatus.QUEUED, OperationStatus.RUNNING):
                self.cancel(op_id)

    async def wait_terminal(self, op_id: str, timeout: float = 10.0) -> Operation:
        """Ожидание перевода операции в терминальный статус — для тестов и остановки ядра."""
        runtime = self._ops.get(op_id)
        if runtime is None:
            archived = self._archived.get(op_id)
            if archived is None:
                raise KeyError(f"unknown operation: {op_id}")
            return archived
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        while runtime.op.status in ACTIVE_STATUSES:
            remaining = deadline - loop.time()
            if remaining <= 0:
                break  # время вышло — вернём текущее состояние
            tasks = [task for task in (runtime.task, runtime.watcher) if task is not None]
            if tasks:
                await asyncio.wait(tasks, timeout=remaining)
            else:
                # В очереди: ждём, пока планировщик запустит задачу.
                await asyncio.sleep(min(0.01, remaining))
        return runtime.op

    async def _watch(self, runtime: _Runtime) -> None:
        """Даёт обработчику `cancel_grace` секунд, затем снимает задачу (10.6.6)."""
        task = runtime.task
        if task is None:  # pragma: no cover — наблюдатель ставится только при работающей задаче
            return
        _, pending = await asyncio.wait({task}, timeout=self._cancel_grace)
        if pending:
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        runtime.watcher = None

    # ——— выполнение —————————————————————————————————————————————————————

    def _schedule(self) -> None:
        """Запускает из очереди всё, чей класс параллельности свободен (10.6.3)."""
        for op_id in list(self._order):
            runtime = self._ops[op_id]
            op = runtime.op
            if op.status is not OperationStatus.QUEUED or runtime.task is not None:
                continue
            queue_class = op.queue_class
            if queue_class is not None and self._slots.get(queue_class) is not None:
                continue
            self._start(runtime)
        self._refresh_queue_notes()

    def _start(self, runtime: _Runtime) -> None:
        op = runtime.op
        if op.queue_class is not None:
            self._slots[op.queue_class] = op.id
        op.status = OperationStatus.RUNNING
        op.started_at = self._clock()
        for step in op.steps:
            if step.status is StepStatus.PENDING:
                # Шаг-пояснение ожидания в очереди закрыт: он не выполнялся.
                step.status = StepStatus.SKIPPED
                step.finished_at = op.started_at
        runtime.writer = self._logs.open_writer(op.id)
        runtime.writer.start_auto_flush()
        runtime.task = asyncio.get_running_loop().create_task(self._run(runtime))
        self._publish_op(op)

    async def _run(self, runtime: _Runtime) -> None:
        try:
            await runtime.handler(OperationContext(self, runtime))
        except CodeError as error:
            if runtime.cancel_event.is_set():
                await self._finish(runtime, OperationStatus.INTERRUPTED, _CANCELLED_ERROR)
            else:
                await self._finish(runtime, OperationStatus.FAILED, self._scrub_error(error.body))
        except asyncio.CancelledError:
            await self._finish(runtime, OperationStatus.INTERRUPTED, _CANCELLED_ERROR)
            return
        except Exception as error:
            technical = f"{type(error).__name__}: {error}"
            await self._finish(
                runtime,
                OperationStatus.FAILED,
                ErrorBody(code="op.failed", technical=self._scrubber.hide(technical)),
            )
        else:
            if runtime.cancel_event.is_set():
                # Обработчик завершился сам после отмены — операция всё равно «прервана».
                await self._finish(runtime, OperationStatus.INTERRUPTED, _CANCELLED_ERROR)
            else:
                await self._finish(runtime, OperationStatus.SUCCEEDED, None)

    async def _finish(
        self, runtime: _Runtime, status: OperationStatus, error: ErrorBody | None
    ) -> None:
        """Завершает операцию из задачи обработчика: закрывает журнал и фиксирует состояние."""
        if runtime.writer is not None:
            await runtime.writer.close()
        self._finalize_state(runtime, status, error)

    def _finalize_state(
        self, runtime: _Runtime, status: OperationStatus, error: ErrorBody | None
    ) -> None:
        """Закрывает шаги, забывает секреты, освобождает слот, пишет историю и событие."""
        op = runtime.op
        now = self._clock()
        closing = (
            StepStatus.FAILED
            if status is OperationStatus.FAILED
            else StepStatus.SUCCEEDED
            if status is OperationStatus.SUCCEEDED
            else StepStatus.SKIPPED
        )
        for step in op.steps:
            if step.status in (StepStatus.RUNNING, StepStatus.PENDING):
                step.status = closing
                step.finished_at = now
        op.status = status
        op.finished_at = now
        op.cancellable = False
        op.error = error
        if runtime.writer is not None:
            op.log_lines = runtime.writer.lines
            op.log_size = runtime.writer.size
            runtime.writer = None
        for value in runtime.secrets:
            self._scrubber.forget(value)
        runtime.secrets.clear()
        if op.queue_class is not None and self._slots.get(op.queue_class) == op.id:
            del self._slots[op.queue_class]
        self._history.append(op)
        self._publish_op(op)
        self._schedule()

    # ——— вызовы контекста ———————————————————————————————————————————————

    def _update_step(
        self,
        runtime: _Runtime,
        step_id: str,
        title: Localized,
        status: StepStatus,
        detail: Params | None,
    ) -> None:
        op = runtime.op
        now = self._clock()
        # Заголовок и подробность шага тоже проходят фильтр: секрет не попадает
        # ни в события op.updated, ни в историю (NFR-OBS-03).
        safe_title = Localized(code=title.code, params=self._scrub_params(title.params))
        safe_detail = self._scrub_params(detail or {})
        existing = next((s for s in op.steps if s.id == step_id), None)
        if existing is None:
            step = OperationStep(id=step_id, title=safe_title, status=status, detail=safe_detail)
            if status is StepStatus.RUNNING:
                step.started_at = now
            if status in _TERMINAL_STEPS:
                step.finished_at = now
            op.steps.append(step)
        else:
            existing.title = safe_title
            if detail is not None:
                existing.detail = safe_detail
            if status is not existing.status:
                existing.status = status
                if status is StepStatus.RUNNING and existing.started_at is None:
                    existing.started_at = now
                if status in _TERMINAL_STEPS:
                    existing.finished_at = now
        self._publish_op(op)

    async def _write_log(self, runtime: _Runtime, text: str, level: LogLevel, stream: str) -> None:
        writer = runtime.writer
        if writer is None:  # pragma: no cover — журнал открывается до вызова обработчика
            return
        scrubbed = self._scrubber.hide(text)
        parts = scrubbed.splitlines() or [""]
        for part in parts:
            number = await writer.write(part, level=level, stream=stream)
            runtime.op.log_lines = writer.lines
            runtime.op.log_size = writer.size
            self._bus.publish(
                "op.log",
                {
                    "line": number,
                    "stream": stream,
                    "level": level.value,
                    "text": part,
                },
                op=runtime.op.id,
            )
        # Уступает цикл событий: поток журнала не мешает другим задачам (CH-05).
        await asyncio.sleep(0)

    def _update_progress(
        self,
        runtime: _Runtime,
        done: int,
        total: int | None,
        unit: str | None,
        rate: float | None,
    ) -> None:
        runtime.op.progress = Progress(done=done, total=total, unit=unit, rate=rate)
        self._publish_op(runtime.op)

    def _register_secret(self, runtime: _Runtime, value: str) -> None:
        if self._scrubber.register(value):
            runtime.secrets.append(value)

    # ——— служебное ——————————————————————————————————————————————————————

    def _publish_op(self, op: Operation) -> None:
        data = cast(dict[str, JsonValue], op.model_dump(mode="json", by_alias=True))
        self._bus.publish("op.updated", {"operation": data}, op=op.id)

    def _refresh_queue_notes(self) -> None:
        """Стоящим в очереди обновляет шаг-пояснение: класс и число операций впереди (FR-OPS-06)."""
        for op_id in self._order:
            runtime = self._ops[op_id]
            op = runtime.op
            if op.status is not OperationStatus.QUEUED or runtime.task is not None:
                continue
            queue_class = op.queue_class
            if queue_class is None:
                continue
            ahead = 1 if self._slots.get(queue_class) is not None else 0
            for earlier in self._order:
                if earlier == op_id:
                    break
                candidate = self._ops[earlier]
                if (
                    candidate.op.queue_class == queue_class
                    and candidate.op.status is OperationStatus.QUEUED
                ):
                    ahead += 1
            note = Localized(
                code="op.step.queued",
                params={"queueClass": queue_class, "ahead": ahead},
            )
            existing = next((s for s in op.steps if s.id == QUEUED_STEP_ID), None)
            if existing is None:
                op.steps.append(
                    OperationStep(id=QUEUED_STEP_ID, title=note, status=StepStatus.PENDING)
                )
                self._publish_op(op)
            elif existing.title != note:
                existing.title = note
                self._publish_op(op)

    def _scrub_params(self, params: Params) -> Params:
        """Скрывает зарегистрированные значения в строковых параметрах (NFR-OBS-03)."""
        return {
            key: self._scrubber.hide(value) if isinstance(value, str) else value
            for key, value in params.items()
        }

    def _scrub_error(self, body: ErrorBody) -> ErrorBody:
        technical = self._scrubber.hide(body.technical)
        params = self._scrub_params(body.params)
        return ErrorBody(
            code=body.code,
            params=params,
            technical=technical,
            details=body.details,
            hints=body.hints,
        )
