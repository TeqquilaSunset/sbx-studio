"""История операций: `history/operations.jsonl`, восстановление, 30 дней (5.5, 10.6.6).

Файл дописывается: одна запись на строку; последняя запись по идентификатору —
действительное состояние операции. Запись снимается при старте операции и при
каждой смене статуса. Очистка переписывает файл атомарно (временный файл и
замена) под общей блокировкой с дописыванием: читатель всегда видит либо
старое, либо новое содержание целиком (NFR-REL-02, 10.7.4).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import queue
import threading
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from pydantic import JsonValue

from sbx_studio.ops.models import (
    ACTIVE_STATUSES,
    Operation,
    OperationStatus,
)
from sbx_studio.platform.paths import long_path
from sbx_studio.shared.models import format_utc, utcnow
from sbx_studio.shared.problems import ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized, Params
from sbx_studio.store.atomic import atomic_write_bytes

RESTART_ERROR_CODE = "op.restarted"  # причина «ядро перезапущено»
DEFAULT_RETENTION_DAYS = 30
DEFAULT_CLEANUP_INTERVAL = 24 * 3600.0
WRITER_IDLE_SECONDS = 1.0  # простой потока-писателя до выхода при пустой очереди

_logger = logging.getLogger(__name__)

# Ключ не читается в валидной строке JSON: строка пропускается с предупреждением.
_RECORD_ERRORS = (KeyError, ValueError, TypeError, AttributeError)


class OperationHistory:
    """Журнал истории операций: дописывание, чтение, очистка по сроку хранения."""

    def __init__(
        self,
        data_dir: Path,
        *,
        clock: Callable[[], datetime] = utcnow,
        retention_days: int = DEFAULT_RETENTION_DAYS,
        cleanup_interval: float = DEFAULT_CLEANUP_INTERVAL,
        scrubber: SecretScrubber | None = None,
    ) -> None:
        self._dir = data_dir / "history"
        self._file = self._dir / "operations.jsonl"
        self._logs_dir = data_dir / "logs" / "operations"
        self._clock = clock
        self._retention_days = retention_days
        self._cleanup_interval = cleanup_interval
        self._scrubber = scrubber
        self._timer: asyncio.Task[None] | None = None
        # Дописывание идёт из двигателя (в том числе из потоков финализации),
        # очистка — из задачи с таймером: общий замок убирает гонку записи и перезаписи.
        self._io_lock = threading.Lock()
        # Очередь одного писателя: двигатель ставит записи без ожидания диска,
        # поток-писатель дописывает их в порядке постановки (10.6.6).
        self._queue: queue.Queue[str] = queue.Queue()
        self._writer: threading.Thread | None = None
        self._writer_lock = threading.Lock()
        # Число пропущенных при последнем чтении нечитаемых записей истории.
        self.unreadable_records: int = 0

    @property
    def file(self) -> Path:
        return self._file

    def append(self, operation: Operation) -> None:
        """Дописывает запись о текущем состоянии операции (5.5)."""
        self._write_lines([self._encode(operation)])

    def enqueue(self, operation: Operation) -> None:
        """Ставит запись в очередь писателя, не дожидаясь диска (10.6.6).

        Снимок операции сериализуется сразу: последующие изменения модели
        не меняют поставленную запись. Порядок постановки — порядок записи.
        """
        line = self._encode(operation)
        with self._writer_lock:
            if self._writer is None or not self._writer.is_alive():
                self._writer = threading.Thread(
                    target=self._write_loop,
                    name="sbx-history-writer",
                    daemon=True,
                )
                self._writer.start()
            self._queue.put(line)

    def flush(self) -> None:
        """Ждёт, пока писатель допишет всё, что поставлено в очередь."""
        self._queue.join()

    def _encode(self, operation: Operation) -> str:
        return json.dumps(self._snapshot(operation), ensure_ascii=False) + "\n"

    def _write_lines(self, lines: list[str]) -> None:
        """Дописывает строки одним открытием файла под общим замком."""
        with self._io_lock:
            self._dir.mkdir(parents=True, exist_ok=True)
            with Path(long_path(self._file)).open("a", encoding="utf-8", newline="\n") as handle:
                handle.write("".join(lines))

    def _write_loop(self) -> None:
        """Поток-писатель: забирает пачку записей из очереди и дописывает её в файл."""
        while True:
            try:
                line = self._queue.get(timeout=WRITER_IDLE_SECONDS)
            except queue.Empty:
                with self._writer_lock:
                    if self._queue.empty():
                        self._writer = None
                        return
                continue
            batch = [line]
            try:
                while True:
                    batch.append(self._queue.get_nowait())
            except queue.Empty:
                pass
            try:
                self._write_lines(batch)
            except Exception:
                _logger.exception("history: append failed")
            finally:
                for _ in batch:
                    self._queue.task_done()

    def read_all(self) -> list[Operation]:
        """Последняя запись на идентификатор, в порядке появления в файле.

        Валидный JSON неожиданной структуры (строка-не-объект, запись без
        обязательных полей, неизвестный статус) пропускается с предупреждением:
        битая строка не должна останавливать старт ядра (NFR-REL-05).
        Число пропущенных записей — в `unreadable_records` (считается заново
        при каждом чтении).
        """
        self.unreadable_records = 0
        latest: dict[str, dict[str, Any]] = {}
        if not self._file.exists():
            return []
        with self._file.open(encoding="utf-8") as handle:
            for line_no, raw in enumerate(handle, start=1):
                raw = raw.strip()
                if not raw:
                    continue
                try:
                    record = json.loads(raw)
                except json.JSONDecodeError:
                    self.unreadable_records += 1
                    _logger.warning("history: skipping unreadable line %d: invalid json", line_no)
                    continue  # обрезанная при падении строка не читается
                if not isinstance(record, dict):
                    self.unreadable_records += 1
                    _logger.warning(
                        "history: skipping unreadable line %d: record is not an object", line_no
                    )
                    continue
                op_id = record.get("id")
                if not isinstance(op_id, str) or op_id == "":
                    self.unreadable_records += 1
                    _logger.warning(
                        "history: skipping unreadable line %d: record has no id", line_no
                    )
                    continue
                latest[op_id] = record
        operations: list[Operation] = []
        for op_id, record in latest.items():
            try:
                operations.append(self._to_operation(record))
            except _RECORD_ERRORS as error:
                self.unreadable_records += 1
                _logger.warning(
                    "history: skipping unreadable record for operation %s: %s: %s",
                    op_id,
                    type(error).__name__,
                    error,
                )
        return operations

    def recover(self) -> list[Operation]:
        """При старте ядра: активные операции получают «прервано — ядро перезапущено» (10.6.6)."""
        self.flush()  # поставленные в очередь записи должны попасть в файл до чтения
        for operation in self.read_all():
            if operation.status in ACTIVE_STATUSES:
                finished = self._clock()
                self.append(
                    operation.model_copy(
                        update={
                            "status": OperationStatus.INTERRUPTED,
                            "finished_at": finished,
                            "cancellable": False,
                            "error": ErrorBody(code=RESTART_ERROR_CODE),
                        }
                    )
                )
        return self.read_all()

    def cleanup(self, now: datetime | None = None) -> int:
        """Удаляет записи старше срока хранения и их журналы; возвращает число операций.

        Файл переписывается атомарно под блокировкой с `append` (NFR-REL-02).
        """
        moment = now or self._clock()
        cutoff = moment - timedelta(days=self._retention_days)
        self.flush()
        with self._io_lock:
            return self._cleanup_locked(cutoff)

    def _cleanup_locked(self, cutoff: datetime) -> int:
        if not self._file.exists():
            return 0
        latest: dict[str, tuple[dict[str, Any], str]] = {}
        order: list[str] = []
        with self._file.open(encoding="utf-8") as handle:
            for raw in handle:
                stripped = raw.strip()
                if not stripped:
                    continue
                try:
                    record = json.loads(stripped)
                except json.JSONDecodeError:
                    continue
                if not isinstance(record, dict):
                    continue
                op_id = record.get("id")
                if not isinstance(op_id, str):
                    continue
                if op_id not in latest:
                    order.append(op_id)
                latest[op_id] = (record, stripped)
        keep_lines: list[str] = []
        purged = 0
        for op_id in order:
            record, raw_line = latest[op_id]
            stamp = _last_timestamp(record)
            if stamp is not None and stamp < cutoff:
                purged += 1
                (self._logs_dir / f"{op_id}.log").unlink(missing_ok=True)
                continue
            keep_lines.append(raw_line)
        if purged:
            self._dir.mkdir(parents=True, exist_ok=True)
            content = "".join(line + "\n" for line in keep_lines)
            atomic_write_bytes(Path(long_path(self._file)), content.encode("utf-8"))
        return purged

    def retention_cutoff(self, now: datetime | None = None) -> datetime:
        """Момент, раньше которого записи и журналы подлежат очистке — для `prune_archived`."""
        moment = now or self._clock()
        return moment - timedelta(days=self._retention_days)

    def configure(self, retention_days: int) -> None:
        """Меняет срок хранения и сразу запускает очистку в отдельном потоке (FR-OPS-07)."""
        self._retention_days = retention_days
        threading.Thread(
            target=self._cleanup_after_configure,
            name="sbx-history-configure",
            daemon=True,
        ).start()

    def _cleanup_after_configure(self) -> None:
        try:
            purged = self.cleanup()
        except Exception:
            _logger.exception("history: cleanup after retention change failed")
            return
        if purged:
            _logger.info("history: purged %d operations after retention change", purged)

    async def start(self) -> None:
        """Очистка при запуске и раз в сутки; интервал и часы инъецируются для тестов.

        Очистка читает и переписывает весь файл — уходит в поток, не блокируя цикл.
        """
        await asyncio.to_thread(self.cleanup)
        if self._timer is None:
            self._timer = asyncio.get_running_loop().create_task(self._run_timer())

    async def stop(self) -> None:
        if self._timer is not None:
            self._timer.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._timer
            self._timer = None
        await asyncio.to_thread(self.flush)

    async def _run_timer(self) -> None:
        while True:
            await asyncio.sleep(self._cleanup_interval)
            await asyncio.to_thread(self.cleanup)

    def _snapshot(self, operation: Operation) -> dict[str, Any]:
        error = operation.error
        return {
            "id": operation.id,
            "type": operation.type,
            "title": {"code": operation.title.code, "params": operation.title.params},
            "status": operation.status.value,
            "createdAt": format_utc(operation.created_at),
            "startedAt": format_utc(operation.started_at) if operation.started_at else None,
            "finishedAt": (format_utc(operation.finished_at) if operation.finished_at else None),
            "steps": len(operation.steps),
            "errorCode": error.code if error else None,
            "errorParams": error.params if error else {},
            "object": operation.object,
            "params": self._scrub_params(operation.params),
            "queueClass": operation.queue_class,
            "logPath": f"logs/operations/{operation.id}.log",
            # Размер журнала на момент записи: восстановленная операция показывает
            # его в карточке, пока журнал читается с диска (5.5, поле добавлено).
            "logLines": operation.log_lines,
            "logSize": operation.log_size,
        }

    def _scrub_params(self, params: Params | None) -> Params | None:
        """Прогоняет параметры операции через фильтр сокрытия (NFR-OBS-03).

        ``None`` остаётся ``None``; вид и JSON-совместимость параметров сохраняются.
        """
        if params is None or self._scrubber is None:
            return params
        return {key: self._scrub_value(value) for key, value in params.items()}

    def _scrub_value(self, value: JsonValue) -> JsonValue:
        assert self._scrubber is not None
        if isinstance(value, str):
            return self._scrubber.hide(value)
        if isinstance(value, list):
            return [self._scrub_value(item) for item in value]
        if isinstance(value, dict):
            return {key: self._scrub_value(item) for key, item in value.items()}
        return value

    def _to_operation(self, record: dict[str, Any]) -> Operation:
        error: ErrorBody | None = None
        if record.get("errorCode"):
            error = ErrorBody(
                code=str(record["errorCode"]),
                params=record.get("errorParams") or {},
            )
        title = record.get("title") or {}
        params = record.get("params")
        return Operation(
            id=record["id"],
            type=record["type"],
            status=OperationStatus(record["status"]),
            title=Localized(
                code=str(title.get("code", "op.title.unknown")), params=title.get("params") or {}
            ),
            object=record.get("object"),
            params=params if isinstance(params, dict) else None,
            queue_class=record.get("queueClass"),
            created_at=_parse_stamp(record.get("createdAt")) or self._clock(),
            started_at=_parse_stamp(record.get("startedAt")),
            finished_at=_parse_stamp(record.get("finishedAt")),
            log_lines=int(record.get("logLines") or 0),
            log_size=int(record.get("logSize") or 0),
            error=error,
        )


def _parse_stamp(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed


def _last_timestamp(record: dict[str, Any]) -> datetime | None:
    """Момент завершения операции: конец, затем начало, затем создание."""
    for key in ("finishedAt", "startedAt", "createdAt"):
        parsed = _parse_stamp(record.get(key))
        if parsed is not None:
            return parsed
    return None
