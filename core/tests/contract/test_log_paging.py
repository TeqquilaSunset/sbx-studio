"""CH-05 (часть про журнал): постраничное чтение `from = next` без пропусков и дублей.

Семантика страницы (10.9): `from` — включительно, `next` — первая непрочитанная
строка. Интерфейс и режим-заглушка читают журнал запросами `from = предыдущий
next`; здесь проверяется, что такая цепочка от 0 до конца выдаёт ровно все
строки по порядку (NFR-PERF-05: страница в 1000 строк читается без сканирования
с начала на каждый запрос — чтение потоковое, один проход).
"""

from __future__ import annotations

from pathlib import Path

from sbx_studio.ops.logs import OperationLogs, OperationLogWriter

TOTAL_LINES = 1200  # больше одной страницы: предел страницы в тесте — 1000
PAGE_LIMIT = 1_000


async def test_paging_from_next_covers_all_lines(tmp_path: Path) -> None:
    """Чтение цепочкой `from = next` от 0 даёт все строки по порядку, без пропусков и дублей."""
    logs = OperationLogs(tmp_path)
    writer = logs.open_writer("op_paging")
    for number in range(1, TOTAL_LINES + 1):
        await writer.write(f"row {number}")
    await writer.close()

    collected: list[int] = []
    seen_text: list[str] = []
    from_line = 0
    pages = 0
    while True:
        page = logs.read("op_paging", from_line=from_line, limit=PAGE_LIMIT)
        pages += 1
        collected.extend(line.line for line in page.lines)
        seen_text.extend(line.text for line in page.lines)
        if page.next == 0:
            break
        from_line = page.next

    assert collected == list(range(1, TOTAL_LINES + 1))
    assert seen_text == [f"row {number}" for number in range(1, TOTAL_LINES + 1)]
    assert pages == 2  # 1000 + 200: две страницы, ни одна строка не потеряна и не задублирована


async def test_text_paging_from_next_covers_all_lines(tmp_path: Path) -> None:
    """format=text: цепочка `from = next + 1`... `from` тоже включителен и не теряет строки."""
    logs = OperationLogs(tmp_path)
    writer = OperationLogWriter(logs.path("op_text"))
    for number in range(1, TOTAL_LINES + 1):
        await writer.write(f"row {number}")
    await writer.close()

    chunks: list[str] = []
    from_line = 1
    while True:
        text = logs.read_text("op_text", from_line=from_line, limit=PAGE_LIMIT)
        if not text:
            break
        chunks.append(text)
        from_line += text.count("\n")

    joined = "".join(chunks)
    assert joined.count("row ") == TOTAL_LINES
    assert "\trow 1\n" in joined  # сырые строки: номер, время, уровень, поток, текст
    assert f"\trow {TOTAL_LINES}\n" in joined
