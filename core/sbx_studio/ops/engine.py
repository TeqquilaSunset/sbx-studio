"""Двигатель операций: состояния, контекст обработчика, очередь, отмена (10.6).

Состояния (10.6.1): `queued → running → succeeded | failed`; при отмене `cancelling → interrupted`.
Отмена из очереди — сразу `interrupted`. Обработчику даётся до `cancel_grace` секунд
на завершение после взведения `ctx.cancel`, затем задача снимается (NFR-REL-01).
Ошибка обработчика даёт `failed`: тело из `CodeError` либо код `op.failed`
с техническим текстом, пропущенным через фильтр сокрытия.

Финализация защищена: слот параллельности и ключ исключения освобождаются до
любого ввода-вывода, сбой `writer.close()`, записи истории или повторная отмена
всё равно приводят операцию в терминальный статус — очередь класса не застивает
(NFR-REL-01).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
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
from sbx_studio.platform.processes import command_scope
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized, Params

CANCEL_GRACE = 5.0  # сколько секунд обработчик может завершаться после отмены (10.6.6)
QUEUED_STEP_ID = "queued"  # идентификатор шага-пояснения ожидания в очереди
LOG_BATCH_LINES = 50  # строк журнала в одном событии op.log (10.6.5)
LOG_BATCH_INTERVAL = 0.05  # секунды: сброс пакета после первой строки (10.6.5)
# Терминальные операции держатся в памяти списком и архивом: 200 последних хватает
# для панели операций и повторного открытия карточки; дальше — только история (5.5).
MAX_TERMINAL_OPERATIONS = 200

_logger = logging.getLogger(__name__)

_CANCELLED_ERROR = ErrorBody(code="op.cancelled")
_TERMINAL_STEPS = frozenset({StepStatus.SUCCEEDED, StepStatus.FAILED, StepStatus.SKIPPED})


def _running_loop() -> asyncio.AbstractEventLoop | None:
    """Живой цикл событий вызывающей стороны; вне цикла — None (остановка ядра)."""
    try:
        return asyncio.get_running_loop()
    except RuntimeError:
        return None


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
        """Пишет строку в журнал операции и в событие; сокрытие — до записи и раздачи.

        Сбой диска исход операции не меняет: строка остаётся в пакете писателя
        (повтор при следующем сбросе) и уходит подписчикам событием `op.log`
        пакетами по 50 строк или через 50 мс (10.6.5).
        """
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

    def set_cancellable(self, cancellable: bool) -> None:
        """Объявляет точку невозврата: дальше операцию отменять нельзя (или снова можно)."""
        self._engine._set_cancellable(self._runtime, cancellable)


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
        self.finalized = False  # защита от двойной финализации (гонка отмены и завершения)
        self.exclusive: str | None = None  # ключ взаимного исключения операции
        self.log_pending: list[JsonValue] = []  # накопленный пакет строк для события op.log
        self.log_flush_task: asyncio.Task[None] | None = None  # таймер сброса пакета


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
        max_terminal: int = MAX_TERMINAL_OPERATIONS,
    ) -> None:
        self._bus = bus
        self._logs = logs
        self._history = history
        self._scrubber = scrubber
        self._cancel_grace = cancel_grace
        self._types = types if types is not None else default_registry()
        self._clock = clock
        self._max_terminal = max(1, max_terminal)
        self._ops: dict[str, _Runtime] = {}
        self._order: list[str] = []  # порядок подачи; список выдаётся новыми сверху
        self._slots: dict[str, str] = {}  # класс параллельности -> идентификатор операции
        self._locks: dict[str, str] = {}  # ключ исключения -> идентификатор операции
        self._archived: dict[str, Operation] = {}  # вытесненные из памяти, ограничены
        self._secret_refs: dict[
            str, int
        ] = {}  # сколько операций держит значение (forget по последней)

    # ——— подача и запросы ———————————————————————————————————————————————

    def submit(
        self,
        handler: OperationHandler,
        *,
        type: str,  # noqa: A002 — имя параметра зафиксировано контрактом
        title: Localized,
        object: str | None = None,  # noqa: A002
        queue_class: str | None = None,
        exclusive: str | None = None,
        cancellable: bool = True,
        params: Params | None = None,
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
        resolved_exclusive = (
            exclusive if exclusive is not None else operation_type.exclusive_for(object)
        )
        op = Operation(
            id=new_operation_id(),
            type=type,
            status=OperationStatus.QUEUED,
            title=title,
            object=object,
            params=params,
            queue_class=resolved_class,
            created_at=self._clock(),
            cancellable=cancellable and operation_type.cancellable,
        )
        runtime = _Runtime(op, handler)
        runtime.exclusive = resolved_exclusive
        self._ops[op.id] = runtime
        self._order.append(op.id)
        # Запись истории с момента подачи (M-6): жёсткое завершение ядра до
        # финализации не теряет операцию — после перезапуска она «прервано».
        self._record_history(op)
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

    def unreadable_records(self) -> int:
        """Число пропущенных нечитаемых записей истории операций (последнее чтение)."""
        return self._history.unreadable_records

    def restore(self) -> None:
        """При старте ядра: незавершённые операции из истории помечаются «прервано» (10.6.6)."""
        for op in self._history.recover():
            self._archived.setdefault(op.id, op)
        self._prune_archived()

    def configure_max_terminal(self, max_terminal: int) -> None:
        """Меняет предел терминальных операций; лишние сразу уходят в архив (FR-OPS-07)."""
        self._max_terminal = max(1, max_terminal)
        self._prune_memory()

    def prune_archived(self, cutoff: datetime) -> int:
        """Выкидывает архив операций, завершившихся раньше срока — вместе с очисткой истории.

        Вызывается корнем композиции рядом с `history.cleanup()`; возвращает число удалённых.
        """
        stale = [
            op.id for op in self._archived.values() if (op.finished_at or op.created_at) < cutoff
        ]
        for op_id in stale:
            del self._archived[op_id]
        return len(stale)

    # ——— отмена —————————————————————————————————————————————————————————

    def cancel(self, op_id: str) -> Operation | None:
        """Отменяет операцию; `None` — операция неизвестна или её отменить нельзя.

        Повторная отмена уже `cancelling` операции идемпотентна: возвращается операция.
        Вне живого цикла событий (остановка ядра, `cancel_all` из `_shutdown`)
        running-операция синхронно переводится в терминальный статус `interrupted`:
        задача обработчика не завершится сама, а исключение обрывало бы отмену
        остальных операций (NFR-REL-01).
        """
        runtime = self._ops.get(op_id)
        if runtime is None:
            return None
        op = runtime.op
        if op.status is OperationStatus.CANCELLING:
            return op  # отмена уже идёт — второй вызов ничего не меняет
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
            loop = _running_loop()
            if loop is None:
                # Цикл не живой: наблюдателя запустить некому — сразу в терминал.
                self._finalize_state(runtime, OperationStatus.INTERRUPTED, _CANCELLED_ERROR)
                return op
            runtime.watcher = loop.create_task(self._watch(runtime))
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
        """Даёт обработчику `cancel_grace` секунд, затем снимает задачу (10.6.6, NFR-REL-01).

        Общий бюджет отмены — не больше `cancel_grace`: первая фаза отводит 0,8
        срока, после ``task.cancel()`` — остаток (0,2 срока, не меньше 0,5 с при
        сроке от 1 с), чтобы отмена не длилась две полные фазы.
        """
        task = runtime.task
        if task is None:  # pragma: no cover — наблюдатель ставится только при работающей задаче
            return
        first_phase = self._cancel_grace * 0.8
        second_phase = self._cancel_grace * 0.2
        if self._cancel_grace >= 1.0:
            second_phase = max(second_phase, 0.5)
        _, pending = await asyncio.wait({task}, timeout=first_phase)
        if pending:
            task.cancel()
            _, stuck = await asyncio.wait({task}, timeout=second_phase)
            if stuck:
                # Обработчик проглотил CancelledError и продолжает: завершаем операцию
                # независимо от задачи, иначе она навсегда `cancelling` (NFR-REL-01).
                _logger.warning(
                    "engine: handler of operation %s ignored cancellation; forcing interrupted",
                    runtime.op.id,
                )
                await self._close_writer(runtime)
                self._finalize_state(runtime, OperationStatus.INTERRUPTED, _CANCELLED_ERROR)
        runtime.watcher = None

    # ——— выполнение —————————————————————————————————————————————————————

    def _schedule(self) -> None:
        """Запускает из очереди всё, чей класс параллельности и ключ исключения свободны (10.6.3).

        Вне живого цикла (остановка ядра) планирование невозможно: запуск задач
        требует цикла. Оставшиеся в очереди операции в этот момент уже
        переводятся в `interrupted` синхронным `cancel_all()`.
        """
        if _running_loop() is None:
            return
        for op_id in list(self._order):
            runtime = self._ops[op_id]
            op = runtime.op
            if op.status is not OperationStatus.QUEUED or runtime.task is not None:
                continue
            queue_class = op.queue_class
            if queue_class is not None and self._slots.get(queue_class) is not None:
                continue
            if runtime.exclusive is not None and self._locks.get(runtime.exclusive) is not None:
                continue
            self._start(runtime)
        self._refresh_queue_notes()

    def _start(self, runtime: _Runtime) -> None:
        op = runtime.op
        if op.queue_class is not None:
            self._slots[op.queue_class] = op.id
        if runtime.exclusive is not None:
            self._locks[runtime.exclusive] = op.id
        op.status = OperationStatus.RUNNING
        op.started_at = self._clock()
        for step in op.steps:
            if step.status is StepStatus.PENDING:
                # Шаг-пояснение ожидания в очереди закрыт: он не выполнялся.
                step.status = StepStatus.SKIPPED
                step.finished_at = op.started_at
        runtime.writer = self._logs.open_writer(op.id)
        runtime.writer.start_auto_flush()
        # Обновление истории до запуска задачи: если ядро умрёт, не успев
        # финализировать, в истории останется running с журналом на месте.
        self._record_history(op)
        runtime.task = asyncio.get_running_loop().create_task(self._run(runtime))
        self._publish_op(op)

    async def _run(self, runtime: _Runtime) -> None:
        """Выполняет обработчик и гарантированно доводит операцию до терминала.

        Любой сбой на пути финализации (диск, история, повторная отмена) оставляет
        операцию завершённой, а слот параллельности — свободным (NFR-REL-01).
        """
        status: OperationStatus = OperationStatus.FAILED
        error: ErrorBody | None = ErrorBody(code="op.failed", technical="finalization crashed")
        try:
            try:
                status, error = await self._execute(runtime)
            except asyncio.CancelledError:
                status, error = OperationStatus.INTERRUPTED, _CANCELLED_ERROR
            await self._finish_safely(runtime, status, error)
        except asyncio.CancelledError:
            _logger.warning("engine: cancelled again while finishing operation %s", runtime.op.id)
            self._finalize_state(runtime, status, error)
        except Exception:
            _logger.exception("engine: finishing crashed for operation %s", runtime.op.id)
            self._finalize_state(runtime, status, error)

    async def _execute(self, runtime: _Runtime) -> tuple[OperationStatus, ErrorBody | None]:
        """Запускает обработчик в области команд операции и классифицирует исход."""
        try:
            # Область команд операции: отмена операции (cancel_active) гасит только
            # процессы, запущенные на пути «обработчик → поток» (10.6.6).
            with command_scope():
                await runtime.handler(OperationContext(self, runtime))
        except asyncio.CancelledError:
            raise
        except CodeError as error:
            if runtime.cancel_event.is_set():
                return OperationStatus.INTERRUPTED, _CANCELLED_ERROR
            return OperationStatus.FAILED, self._scrub_error(error.body)
        except Exception as error:
            technical = f"{type(error).__name__}: {error}"
            return (
                OperationStatus.FAILED,
                ErrorBody(code="op.failed", technical=self._scrubber.hide(technical)),
            )
        if runtime.cancel_event.is_set():
            # Обработчик завершился сам после отмены — операция всё равно «прервана».
            return OperationStatus.INTERRUPTED, _CANCELLED_ERROR
        return OperationStatus.SUCCEEDED, None

    async def _finish_safely(
        self, runtime: _Runtime, status: OperationStatus, error: ErrorBody | None
    ) -> None:
        """Финализация с защитой: сбой не оставляет операцию активной."""
        try:
            await self._finish(runtime, status, error)
        except Exception:
            _logger.exception(
                "engine: finalization failed for operation %s; forcing terminal status",
                runtime.op.id,
            )
            self._finalize_state(runtime, status, error)
            self._record_history(runtime.op)  # повтор: последняя запись в истории важнее

    async def _finish(
        self, runtime: _Runtime, status: OperationStatus, error: ErrorBody | None
    ) -> None:
        """Обычная финализация: журнал, состояние, история — тяжёлое вне цикла событий."""
        await self._close_writer(runtime)
        self._finalize_state(runtime, status, error, record_history=False)
        self._record_history(runtime.op)
        # Терминальная запись дожидается диска в потоке: цикл событий не занят,
        # а к возврату операции она уже в истории.
        await asyncio.to_thread(self._history.flush)

    async def _close_writer(self, runtime: _Runtime) -> None:
        """Останавливает запись журнала; сбой диска не мешает финализации."""
        writer = runtime.writer
        if writer is None:
            return
        runtime.writer = None
        runtime.op.log_lines = writer.lines
        runtime.op.log_size = writer.size
        try:
            await writer.close()
        except Exception:
            _logger.exception("engine: log writer close failed for operation %s", runtime.op.id)

    def _finalize_state(
        self,
        runtime: _Runtime,
        status: OperationStatus,
        error: ErrorBody | None,
        *,
        record_history: bool = True,
    ) -> None:
        """Фиксирует терминальное состояние; идемпотентна и переживает любой сбой.

        Слот параллельности и ключ исключения освобождаются первыми — их застой
        блокирует очередь класса и операции того же образа.
        """
        op = runtime.op
        self._release_slot(op)
        self._release_exclusive(runtime)
        # Остаток журнала уходит до терминального op.updated: строки не теряются и идут по порядку.
        self._flush_log(runtime)
        if runtime.finalized:
            return
        runtime.finalized = True
        if op.status in ACTIVE_STATUSES:
            self._apply_terminal_state(runtime, status, error)
            for value in runtime.secrets:
                self._forget_secret(value)
            runtime.secrets.clear()
            if record_history:
                self._record_history(op)
        self._prune_memory()
        self._safe_publish(op)
        self._safe_schedule()

    def _release_slot(self, op: Operation) -> None:
        if op.queue_class is not None and self._slots.get(op.queue_class) == op.id:
            del self._slots[op.queue_class]

    def _release_exclusive(self, runtime: _Runtime) -> None:
        exclusive = runtime.exclusive
        if exclusive is not None and self._locks.get(exclusive) == runtime.op.id:
            del self._locks[exclusive]

    def _apply_terminal_state(
        self, runtime: _Runtime, status: OperationStatus, error: ErrorBody | None
    ) -> None:
        """Переводит модель операции в терминальное состояние — только память, без ввода-вывода."""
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
        if runtime.writer is not None:  # форсированный путь: забираем счётчики писателя
            op.log_lines = runtime.writer.lines
            op.log_size = runtime.writer.size
            runtime.writer = None

    def _record_history(self, op: Operation) -> None:
        """Ставит запись истории в очередь писателя.

        Файл дописывается отдельным потоком (10.6.6): цикл событий не ждёт диск
        ни на подаче, ни на старте операции. Сбой журналируется и не роняет двигатель.
        """
        try:
            self._history.enqueue(op)
        except Exception:
            _logger.exception("engine: history append failed for operation %s", op.id)

    def _safe_publish(self, op: Operation) -> None:
        try:
            self._publish_op(op)
        except Exception:
            _logger.exception("engine: failed to publish final event for operation %s", op.id)

    def _safe_schedule(self) -> None:
        try:
            self._schedule()
        except Exception:
            _logger.exception("engine: failed to reschedule queue after finalization")

    # ——— память —————————————————————————————————————————————————————————

    def _prune_memory(self) -> None:
        """Вытесняет терминальные операции из памяти за пределом `max_terminal` в архив."""
        terminal = [
            (
                op_id,
                self._ops[op_id].op.finished_at or self._ops[op_id].op.created_at,
            )
            for op_id in self._ops
            if self._ops[op_id].op.status not in ACTIVE_STATUSES
        ]
        excess = len(terminal) - self._max_terminal
        if excess > 0:
            terminal.sort(key=lambda item: item[1])
            for op_id, _ in terminal[:excess]:
                op = self._ops.pop(op_id).op
                if op_id in self._order:
                    self._order.remove(op_id)
                self._archived.setdefault(op.id, op)
        self._prune_archived()

    def _prune_archived(self) -> None:
        """Ограничивает архив `max_terminal` самыми новыми операциями."""
        while len(self._archived) > self._max_terminal:
            oldest = min(self._archived.values(), key=lambda op: op.finished_at or op.created_at)
            del self._archived[oldest.id]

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
            try:
                number = await writer.write(part, level=level, stream=stream)
            except OSError as error:
                # Сбой строки журнала исход операции не меняет (NFR-REL-01):
                # строка осталась в пакете писателя и дойдёт при следующем сбросе.
                _logger.warning(
                    "engine: log write failed for operation %s: %s", runtime.op.id, error
                )
                number = writer.lines  # номер уже выдан, строка ждёт сброса
            runtime.op.log_lines = writer.lines
            runtime.op.log_size = writer.size
            entry: Params = {
                "line": number,
                "stream": stream,
                "level": level.value,
                "text": part,
            }
            runtime.log_pending.append(entry)
            if len(runtime.log_pending) >= LOG_BATCH_LINES:
                self._flush_log(runtime)
            elif runtime.log_flush_task is None:
                runtime.log_flush_task = asyncio.get_running_loop().create_task(
                    self._flush_log_later(runtime)
                )
        # Уступает цикл событий: поток журнала не мешает другим задачам (CH-05).
        await asyncio.sleep(0)

    async def _flush_log_later(self, runtime: _Runtime) -> None:
        """Отправляет накопленный пакет по таймеру — 50 мс после первой строки (10.6.5)."""
        try:
            await asyncio.sleep(LOG_BATCH_INTERVAL)
        except asyncio.CancelledError:
            return
        runtime.log_flush_task = None
        self._flush_log(runtime)

    def _flush_log(self, runtime: _Runtime) -> None:
        """Публикует накопленные строки одним событием op.log в порядке записи (10.6.5)."""
        timer = runtime.log_flush_task
        runtime.log_flush_task = None
        if timer is not None and not timer.done():
            # Цикл уже остановлен (остановка ядра) — остаток уходит синхронно из финализации.
            with contextlib.suppress(RuntimeError):
                timer.cancel()
        if not runtime.log_pending:
            return
        lines = runtime.log_pending
        runtime.log_pending = []
        self._bus.publish("op.log", {"lines": lines}, op=runtime.op.id)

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

    def _set_cancellable(self, runtime: _Runtime, cancellable: bool) -> None:
        """Меняет признак отменяемости работающей операции и публикует op.updated."""
        op = runtime.op
        if op.status is not OperationStatus.RUNNING or op.cancellable == cancellable:
            return
        op.cancellable = cancellable
        self._publish_op(op)

    def _register_secret(self, runtime: _Runtime, value: str) -> None:
        """Регистрирует значение со счётчиком: маска живёт до конца последней операции."""
        if self._scrubber.register(value):
            runtime.secrets.append(value)
            self._secret_refs[value] = self._secret_refs.get(value, 0) + 1

    def _forget_secret(self, value: str) -> None:
        remaining = self._secret_refs.get(value, 0) - 1
        if remaining > 0:
            self._secret_refs[value] = remaining
        else:
            self._secret_refs.pop(value, None)
            self._scrubber.forget(value)

    # ——— служебное ——————————————————————————————————————————————————————

    def _publish_op(self, op: Operation) -> None:
        data = cast(dict[str, JsonValue], op.model_dump(mode="json", by_alias=True))
        self._bus.publish("op.updated", {"operation": data}, op=op.id)

    def _refresh_queue_notes(self) -> None:
        """Стоящим в очереди обновляет пояснение: класс, блокировки и число операций впереди."""
        for op_id in self._order:
            runtime = self._ops[op_id]
            op = runtime.op
            if op.status is not OperationStatus.QUEUED or runtime.task is not None:
                continue
            queue_class = op.queue_class
            if queue_class is None:
                continue
            ahead = 1 if self._slots.get(queue_class) is not None else 0
            if runtime.exclusive is not None:
                holder = self._locks.get(runtime.exclusive)
                if holder is not None and holder != op_id:
                    ahead += 1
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
        return {key: self._scrub_value(value) for key, value in params.items()}

    def _scrub_value(self, value: JsonValue) -> JsonValue:
        """Рекурсивно скрывает значения в строках, списках и вложенных параметрах."""
        if isinstance(value, str):
            return self._scrubber.hide(value)
        if isinstance(value, list):
            return [self._scrub_value(item) for item in value]
        if isinstance(value, dict):
            return {key: self._scrub_value(item) for key, item in value.items()}
        return value

    def _scrub_error(self, body: ErrorBody) -> ErrorBody:
        """Пропускает через фильтр всё тело ошибки: техтекст, параметры, подробности и вывод."""
        technical = self._scrubber.hide(body.technical)
        params = self._scrub_params(body.params)
        hints = [self._scrubber.hide(hint) for hint in body.hints]
        details = [
            issue.model_copy(
                update={
                    "hint": self._scrubber.hide(issue.hint) if issue.hint else issue.hint,
                    "params": self._scrub_params(issue.params),
                }
            )
            for issue in body.details
        ]
        return ErrorBody(
            code=body.code,
            params=params,
            technical=technical,
            details=details,
            hints=hints,
            output=self._scrubber.hide(body.output),
        )
