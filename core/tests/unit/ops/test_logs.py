"""Тесты журналов операций: пакетная запись, предел размера, чтение с позиции (T-1.4.2)."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path

import pytest

from sbx_studio.ops.logs import (
    FLUSH_LINES,
    OperationLogs,
    OperationLogWriter,
    check_operation_id,
)
from sbx_studio.ops.models import LogLevel
from sbx_studio.platform.paths import long_path


async def test_write_and_read_paging(tmp_path: Path) -> None:
    """Чтение страницами: `from` включительно, `next` — первая непрочитанная, 0 на конце."""
    logs = OperationLogs(tmp_path)
    writer = logs.open_writer("op_1")
    for number in range(1, 6):
        await writer.write(f"line {number}")
    await writer.close()

    page1 = logs.read("op_1", limit=2)
    assert [line.line for line in page1.lines] == [1, 2]
    assert [line.text for line in page1.lines] == ["line 1", "line 2"]
    assert page1.next == 3

    page2 = logs.read("op_1", from_line=page1.next, limit=10)
    assert [line.line for line in page2.lines] == [3, 4, 5]
    assert page2.next == 0  # конец файла

    # `from` включительно: строка 5 отдаётся; за концом файла — пустая страница.
    tail = logs.read("op_1", from_line=5)
    assert [line.line for line in tail.lines] == [5]
    empty = logs.read("op_1", from_line=6)
    assert empty.lines == [] and empty.next == 0


async def test_writer_batches_at_256_lines(tmp_path: Path) -> None:
    """Пакетная запись: после 256 строк пакет уже на диске, до — нет (10.6.4)."""
    logs = OperationLogs(tmp_path)
    writer = logs.open_writer("op_batch")

    await writer.write("early")
    assert not logs.path("op_batch").exists()  # ещё в пакете

    for number in range(FLUSH_LINES - 1):
        await writer.write(f"bulk {number}")

    assert logs.path("op_batch").exists()  # 256-я строка вытолкнула пакет на диск
    assert writer.size > 0
    await writer.close()
    assert writer.lines == FLUSH_LINES


async def test_auto_flush_by_timer(tmp_path: Path) -> None:
    """Периодический сброс: строка попадает на диск по таймеру, без порога в 256 строк."""
    logs = OperationLogs(tmp_path)
    writer = OperationLogWriter(logs.path("op_timer"), flush_lines=10_000, flush_interval=0.02)
    writer.start_auto_flush()
    await writer.write("timed line")
    for _ in range(100):
        await asyncio.sleep(0.01)
        if logs.path("op_timer").exists():
            break
    await writer.close()

    page = logs.read("op_timer")
    assert [line.text for line in page.lines] == ["timed line"]


async def test_truncation_keeps_marker_and_tail(tmp_path: Path) -> None:
    """Превышение предела: начало обрезано, вверху отметка, нумерация стабильна (10.6.4)."""
    logs = OperationLogs(tmp_path)
    limit = 2_000
    writer = logs.open_writer("op_big", max_bytes=limit)

    for number in range(1, 41):
        await writer.write("x" * 80 + f" {number:03d}")  # ~85 байт на строку
    await writer.close()

    raw_path = logs.path("op_big")
    assert raw_path.stat().st_size <= limit

    with raw_path.open(encoding="utf-8") as handle:
        first_line = handle.readline().strip()
    assert first_line.startswith("# removed ")
    removed = int(first_line.split()[2])
    assert removed > 0

    page = logs.read("op_big")
    numbers = [line.line for line in page.lines]
    assert numbers == list(range(removed + 1, 41))  # номера по порядку записи
    assert page.lines[-1].text.endswith("040")  # хвост цел


async def test_flush_failure_keeps_batch(tmp_path: Path) -> None:
    """Сбой диска возвращает пакет в очередь: строки не теряются, попытка повторяется.

    До правки пакет очищался до записи — сбой терял строки навсегда.
    """
    logs = OperationLogs(tmp_path)
    writer = logs.open_writer("op_stuck")
    await writer.write("line-1")
    await writer.write("line-2")

    blocker = tmp_path / "logs"  # каталог на месте каталога журналов — запись падает
    blocker.write_text("blocker", encoding="utf-8")

    with pytest.raises(OSError):
        await writer.flush()
    assert len(writer._pending) == 2  # пакет вернулся в очередь

    blocker.unlink()  # устранили проблему — те же строки дошли до диска
    await writer.flush()
    page = logs.read("op_stuck")
    assert [line.text for line in page.lines] == ["line-1", "line-2"]


async def test_auto_flush_survives_transient_failure(tmp_path: Path) -> None:
    """Сбой периодического сброса не убивает задачу; хвост журнала доходит до диска.

    До правки одна ошибка записи (файл на мгновение занят антивирусом)
    завершала задачу навсегда, а close() падал на мёртвой задаче —
    финальный сброс не выполнялся и хвост терялся (ревью P1).
    """
    logs = OperationLogs(tmp_path)
    blocker = tmp_path / "logs"  # каталог на месте каталога журналов — запись падает
    blocker.write_text("blocker", encoding="utf-8")
    writer = OperationLogWriter(logs.path("op_res"), flush_lines=10_000, flush_interval=0.02)
    writer.start_auto_flush()

    await writer.write("first")
    await asyncio.sleep(0.08)  # несколько тактов: сброс падал, но задача жива
    assert writer._flusher is not None and not writer._flusher.done()
    assert not logs.path("op_res").exists()  # пакет вернулся в очередь, на диск не попал

    blocker.unlink()  # причина ушла — дальнейшие сбросы удачны
    await writer.write("second")
    await writer.close()

    page = logs.read("op_res")
    assert [line.text for line in page.lines] == ["first", "second"]


async def test_truncation_repeats_and_counts_accumulate(tmp_path: Path) -> None:
    """Повторная обрезка суммирует отметки: число удалённых строк считается верно."""
    logs = OperationLogs(tmp_path)
    limit = 2_000
    writer = logs.open_writer("op_repeat", max_bytes=limit)

    for number in range(1, 41):
        await writer.write("y" * 80 + f" {number:03d}")
    for number in range(41, 81):
        await writer.write("z" * 80 + f" {number:03d}")
    await writer.close()

    raw_path = logs.path("op_repeat")
    assert raw_path.stat().st_size <= limit

    with raw_path.open(encoding="utf-8") as handle:
        first_line = handle.readline().strip()
    removed = int(first_line.split()[2])
    assert removed >= 40  # обе волны строк: старые отрезаны суммарно

    page = logs.read("op_repeat")
    numbers = [line.line for line in page.lines]
    assert numbers == list(range(removed + 1, 81))
    assert page.lines[-1].text.endswith("080")
    assert not list(tmp_path.rglob("*.trunc"))  # временный файл заменён и убран


async def test_read_text_returns_raw_lines(tmp_path: Path) -> None:
    """format=text: сырые строки файла, включая отметку об обрезке в начале."""
    logs = OperationLogs(tmp_path)
    writer = logs.open_writer("op_text")
    await writer.write("hello")
    await writer.write("world")
    await writer.close()

    text = logs.read_text("op_text")
    assert "hello" in text and "world" in text
    assert text.count("\n") == 2

    tail = logs.read_text("op_text", from_line=2)
    assert "hello" not in tail and "world" in tail

    missing = logs.read_text("op_absent")
    assert missing == ""


async def test_log_line_fields_round_trip(tmp_path: Path) -> None:
    """Время, уровень и поток сохраняются и читаются обратно."""
    logs = OperationLogs(tmp_path)
    writer = logs.open_writer("op_fields")
    await writer.write("with fields", level=LogLevel.WARNING, stream="stderr")
    await writer.close()

    page = logs.read("op_fields")
    assert len(page.lines) == 1
    line = page.lines[0]
    assert line.level is LogLevel.WARNING
    assert line.stream == "stderr"
    assert line.ts.tzinfo is not None


def test_operation_id_validation(tmp_path: Path) -> None:
    """Идентификатор с разделителями пути отклоняется — выйти из каталога нельзя."""
    with pytest.raises(ValueError):
        check_operation_id("../settings.json")
    with pytest.raises(ValueError):
        check_operation_id("")
    assert check_operation_id("op_abc-123") == "op_abc-123"


@pytest.mark.skipif(os.name != "nt", reason="предел 260 символов актуален только на Windows")
async def test_deep_path_writer_round_trip(tmp_path: Path) -> None:
    """Журнал в глубоком каталоге пишется и читается: префикс длинных путей (NFR-CMP-04)."""
    deep = tmp_path
    for _ in range(3):
        deep = deep / ("d" * 100)
    assert len(str(deep)) > 260
    logs = OperationLogs(deep)
    writer = OperationLogWriter(logs.path("op_deep"))
    await writer.write("deep line")
    await writer.close()
    assert writer.size > 0
    raw = Path(long_path(logs.path("op_deep"))).read_text(encoding="utf-8")
    assert "deep line" in raw
