"""Журналы операций: текстовые файлы `logs/operations/<id>.log` с пакетной записью (10.6.4, TD-05).

Формат строки файла: `<номер>\\t<время>\\t<уровень>\\t<поток>\\t<текст>`. Номера строк —
по порядку записи, поэтому после обрезки начала файла нумерация остаётся стабильной
и позиция `from` при чтении не ломается.
"""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Callable
from datetime import datetime
from pathlib import Path

from sbx_studio.ops.models import LogLevel, LogLine, LogPage
from sbx_studio.platform.paths import long_path
from sbx_studio.shared.models import format_utc, utcnow

DEFAULT_MAX_BYTES = 100 * 1024 * 1024  # предел файла журнала (10.6.4)
FLUSH_LINES = 256  # пакет: строк или...
FLUSH_INTERVAL = 0.1  # ...100 мс — что раньше
_MARKER_RESERVE = 128  # запас под отметку об обрезке в начале файла
_TRUNCATE_CHUNK = 1 << 20  # обрезка и перезапись читают файл кусками, не целиком

_SEPARATOR = "\t"
_MARKER_PREFIX = "# "

# Строка журнала: номер, время, уровень, поток, текст.
_FIELDS = 5

_logger = logging.getLogger(__name__)


def check_operation_id(op_id: str) -> str:
    """Отсекает идентификаторы, через которые можно выйти из каталога журналов."""
    if not op_id or any(not (c.isalnum() or c in "_-") for c in op_id):
        raise ValueError(f"bad operation id: {op_id!r}")
    return op_id


class OperationLogWriter:
    """Пишет журнал одной операции пакетами: 256 строк или 100 мс — что раньше (10.6.4)."""

    def __init__(
        self,
        path: Path,
        *,
        max_bytes: int = DEFAULT_MAX_BYTES,
        flush_lines: int = FLUSH_LINES,
        flush_interval: float = FLUSH_INTERVAL,
        clock: Callable[[], datetime] = utcnow,
    ) -> None:
        self._path = path
        self._max_bytes = max_bytes
        self._flush_lines = flush_lines
        self._flush_interval = flush_interval
        self._clock = clock
        self._pending: list[LogLine] = []
        self._flusher: asyncio.Task[None] | None = None
        self._flush_lock = asyncio.Lock()  # сбросы из записи и таймера не перемешиваются
        self._lines = 0
        self._removed_lines = 0  # строки, отрезанные прошлыми обрезками
        self._truncations = 0  # отметки об обрезке — тоже строки в файле
        self._size = path.stat().st_size if path.exists() else 0

    @property
    def lines(self) -> int:
        return self._lines

    @property
    def size(self) -> int:
        return self._size

    def start_auto_flush(self) -> None:
        """Запускает периодический сброс пакета по таймеру (100 мс)."""
        if self._flusher is None:
            self._flusher = asyncio.get_running_loop().create_task(self._auto_flush())

    async def write(
        self, text: str, *, level: LogLevel = LogLevel.INFO, stream: str = "stdout"
    ) -> int:
        """Добавляет строку и возвращает её номер; нумерация — по порядку записи."""
        self._lines += 1
        line = LogLine(line=self._lines, ts=self._clock(), stream=stream, level=level, text=text)
        self._pending.append(line)
        if len(self._pending) >= self._flush_lines:
            await self.flush()
        return line.line

    async def flush(self) -> None:
        """Дописывает накопленный пакет на диск; при превышении предела обрезает начало.

        Запись идёт в потоке — цикл событий не блокируется объёмом пакета.
        Сбой возвращает пакет в очередь: строки не теряются, следующее
        касание журнала повторит попытку (диск полный, файл занят и т.п.).
        Отмена сброса (close() останавливает периодическую задачу) пакет тоже
        не теряет: поток уже пишет его на диск — результат дожидается своего
        хода, затем пакет либо остаётся записанным, либо возвращается в очередь.
        """
        if not self._pending:
            return
        async with self._flush_lock:
            if not self._pending:
                return
            batch = self._pending
            self._pending = []
            # Задача, а не сырая корутина: после отмены ожидания её можно
            # ждать повторно — пакет в полёте не теряется.
            write_task = asyncio.ensure_future(asyncio.to_thread(self._write_batch, batch))
            try:
                self._size = await asyncio.shield(write_task)
            except asyncio.CancelledError:
                try:
                    self._size = await write_task
                except OSError:
                    self._pending[:0] = batch  # порядок сохранён
                raise
            except OSError:
                self._pending[:0] = batch  # пакет возвращается на место, порядок сохранён
                raise

    def _fs_path(self) -> Path:
        """Путь для файловых операций: с префиксом длинных путей (NFR-CMP-04)."""
        return Path(long_path(self._path))

    def _write_batch(self, batch: list[LogLine]) -> int:
        """Пишет пакет и возвращает размер файла; синхронно — вызывается из потока."""
        fs_path = self._fs_path()
        fs_path.parent.mkdir(parents=True, exist_ok=True)
        with fs_path.open("a", encoding="utf-8", newline="\n") as handle:
            for line in batch:
                handle.write(self._encode(line))
        size = fs_path.stat().st_size
        if size > self._max_bytes:
            size = self._truncate(size)
        return size

    async def close(self) -> None:
        """Останавливает периодический сброс и дописывает остаток.

        Результат задачи сброса забирается без проброса: сбой периодического
        сброса не мешает финальному. Финальный сброс может упасть (диск) —
        исключение уходит вызывающему, пакет остаётся в очереди.
        """
        if self._flusher is not None:
            self._flusher.cancel()
            await asyncio.gather(self._flusher, return_exceptions=True)
            self._flusher = None
        await self.flush()

    async def _auto_flush(self) -> None:
        """Периодический сброс переживает сбой записи: одна ошибка не убивает задачу."""
        while True:
            await asyncio.sleep(self._flush_interval)
            try:
                await self.flush()
            except OSError as error:
                # Файл могло на мгновение занять антивирус, диск мог стать полным:
                # пакет вернулся в очередь, повтор — на следующем такте (NFR-REL-05).
                _logger.warning("log flush failed for %s: %s", self._path.name, error)

    def _encode(self, line: LogLine) -> str:
        return (
            f"{line.line}{_SEPARATOR}{format_utc(line.ts)}{_SEPARATOR}"
            f"{line.level.value}{_SEPARATOR}{line.stream}{_SEPARATOR}{line.text}\n"
        )

    def _truncate(self, size: int) -> int:
        """Обрезает начало файла до предела, не поднимая его целиком в память (10.6.4).

        Ищет первую границу строки, с которой хвост помещается в бюджет, и переписывает
        файл за один проход кусками. Возвращает новый размер; число отрезанных строк
        идёт в отметку в начале файла.
        """
        budget = self._max_bytes - _MARKER_RESERVE
        threshold = max(0, size - budget)  # минимальное смещение, при котором хвост влезает
        cut: int | None = None
        kept_newlines = 0
        with self._fs_path().open("rb") as handle:
            position = 0
            while position < size:
                block = handle.read(_TRUNCATE_CHUNK)
                if not block:
                    break
                if cut is None:
                    index = block.find(b"\n")
                    while index != -1:
                        candidate = position + index + 1
                        if candidate >= threshold:
                            cut = candidate
                            kept_newlines = block.count(b"\n", index + 1)
                            break
                        index = block.find(b"\n", index + 1)
                    if cut is None:
                        position += len(block)
                        continue
                else:
                    kept_newlines += block.count(b"\n")
                position += len(block)
        if cut is None:
            cut = size  # одна строка длиннее бюджета — остаётся только отметка
            kept_newlines = 0
        # Строк в файле: записанные минус отрезанные раньше плюс прошлые отметки.
        in_file = self._lines - self._removed_lines + self._truncations
        removed = in_file - kept_newlines
        marker = (
            f"{_MARKER_PREFIX}removed {removed} earlier lines "
            f"to stay under {self._max_bytes} bytes\n"
        )
        new_size = self._rewrite_tail(marker.encode("utf-8"), cut)
        self._removed_lines += removed
        self._truncations += 1
        return new_size

    def _rewrite_tail(self, marker: bytes, cut: int) -> int:
        """Переписывает файл как отметку плюс хвост после `cut`; возвращает новый размер."""
        fs_path = self._fs_path()
        tmp = fs_path.with_name(fs_path.name + ".trunc")
        try:
            with fs_path.open("rb") as source, tmp.open("wb") as target:
                target.write(marker)
                source.seek(cut)
                while True:
                    block = source.read(_TRUNCATE_CHUNK)
                    if not block:
                        break
                    target.write(block)
            os.replace(tmp, fs_path)
        except OSError:
            tmp.unlink(missing_ok=True)
            raise
        return fs_path.stat().st_size


def _parse(raw: str) -> LogLine | None:
    """Разбирает строку файла журнала; отметки об обрезке и мусор пропускает."""
    raw = raw.rstrip("\n")
    if not raw or raw.startswith(_MARKER_PREFIX):
        return None
    parts = raw.split(_SEPARATOR, _FIELDS - 1)
    if len(parts) != _FIELDS:
        return None
    try:
        number = int(parts[0])
        ts = datetime.fromisoformat(parts[1].replace("Z", "+00:00"))
        level = LogLevel(parts[2])
    except ValueError:
        return None
    return LogLine(line=number, ts=ts, level=level, stream=parts[3], text=parts[4])


class OperationLogs:
    """Каталог журналов операций: запись через писателя, чтение с позиции постранично."""

    def __init__(self, data_dir: Path) -> None:
        self._root = data_dir / "logs" / "operations"

    def path(self, op_id: str) -> Path:
        return self._root / f"{check_operation_id(op_id)}.log"

    def open_writer(self, op_id: str, *, max_bytes: int = DEFAULT_MAX_BYTES) -> OperationLogWriter:
        return OperationLogWriter(self.path(op_id), max_bytes=max_bytes)

    def read(self, op_id: str, *, from_line: int = 0, limit: int = 1000) -> LogPage:
        """Читает строки, начиная с номера `from_line` включительно; файл читается потоково.

        Семантика страницы (10.9): `next` в ответе — первая непрочитанная строка;
        запрос с `from = next` продолжает чтение без пропусков и дублей.
        """
        page = LogPage(lines=[], next=0)
        if not self.path(op_id).exists():
            return page
        collected = 0
        with self.path(op_id).open(encoding="utf-8") as handle:
            for raw in handle:
                parsed = _parse(raw)
                if parsed is None or parsed.line < from_line:
                    continue
                if collected >= limit:
                    page.next = parsed.line  # есть ещё строки — читать дальше с неё
                    break
                page.lines.append(parsed)
                collected += 1
        return page

    def read_text(self, op_id: str, *, from_line: int = 0, limit: int = 1000) -> str:
        """Сырые строки файла с номера `from_line` включительно — для скачивания (format=text)."""
        if not self.path(op_id).exists():
            return ""
        chunks: list[str] = []
        collected = 0
        with self.path(op_id).open(encoding="utf-8") as handle:
            for raw in handle:
                parsed = _parse(raw)
                if parsed is None:
                    if from_line == 0:
                        chunks.append(raw)  # отметку об обрезке видно в начале файла
                    continue
                if parsed.line < from_line:
                    continue
                if collected >= limit:
                    break
                chunks.append(raw)
                collected += 1
        return "".join(chunks)
