"""Счётчик нечитаемых записей истории операций (СИСТ-6, T-3.13.98)."""

from __future__ import annotations

from datetime import timedelta
from pathlib import Path

from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.models import Operation, OperationStatus
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.text import Localized

TITLE = Localized(code="op.title.render", params={"image": "demo"})


def _operation(op_id: str, status: OperationStatus) -> Operation:
    now = utcnow()
    active = status in (OperationStatus.QUEUED, OperationStatus.RUNNING)
    return Operation(
        id=op_id,
        type="image.render",
        status=status,
        title=TITLE,
        created_at=now,
        started_at=now,
        finished_at=None if active else now + timedelta(minutes=1),
    )


def test_clean_history_counts_no_unreadable_records(tmp_path: Path) -> None:
    """Целая история: счётчик ноль, запись читается."""
    history = OperationHistory(tmp_path)
    assert history.unreadable_records == 0
    history.append(_operation("op_good", OperationStatus.SUCCEEDED))

    restored = history.read_all()

    assert [op.id for op in restored] == ["op_good"]
    assert history.unreadable_records == 0


def test_broken_lines_are_counted_and_whole_records_read(tmp_path: Path) -> None:
    """Обрезанная строка и строка не-JSON: обе пропущены и посчитаны, целое читается."""
    history = OperationHistory(tmp_path)
    history.append(_operation("op_good", OperationStatus.SUCCEEDED))
    with history.file.open("a", encoding="utf-8") as handle:
        handle.write('{"id": "op_truncated", "typ\n')
        handle.write("not a json line\n")

    restored = history.read_all()

    assert [op.id for op in restored] == ["op_good"]
    assert history.unreadable_records == 2

    # Повторная перечитка считает заново, а не накапливает.
    assert [op.id for op in history.read_all()] == ["op_good"]
    assert history.unreadable_records == 2


def test_unexpected_structures_and_bad_fields_are_counted(tmp_path: Path) -> None:
    """Не-объект, запись без идентификатора и запись с неверными полями — по одной."""
    history = OperationHistory(tmp_path)
    history.file.parent.mkdir(parents=True, exist_ok=True)
    now = utcnow().isoformat().replace("+00:00", "Z")
    history.file.write_text(
        "\n".join(
            [
                "[1, 2, 3]",
                '{"type": "image.render"}',
                (
                    '{"id": "op_bad_status", "type": "image.render",'
                    f' "status": "bogus", "createdAt": "{now}"}}'
                ),
                (
                    '{"id": "op_good", "type": "image.render",'
                    f' "status": "succeeded", "createdAt": "{now}"}}'
                ),
            ]
        )
        + "\n",
        encoding="utf-8",
    )

    restored = history.read_all()

    assert [op.id for op in restored] == ["op_good"]
    assert history.unreadable_records == 3


def test_recover_fills_unreadable_counter(tmp_path: Path) -> None:
    """recover() тоже заполняет счётчик: битая строка учтена при восстановлении."""
    history = OperationHistory(tmp_path)
    history.append(_operation("op_running", OperationStatus.RUNNING))
    with history.file.open("a", encoding="utf-8") as handle:
        handle.write("{broken\n")

    recovered = history.recover()

    assert [op.id for op in recovered] == ["op_running"]
    assert recovered[0].status is OperationStatus.INTERRUPTED
    assert history.unreadable_records == 1
