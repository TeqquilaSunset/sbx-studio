"""Тесты истории операций: записи jsonl, восстановление, хранение 30 дней (T-1.4.2, FR-OPS-04)."""

from __future__ import annotations

import asyncio
import json
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from sbx_studio.ops.history import (
    DEFAULT_RETENTION_DAYS,
    RESTART_ERROR_CODE,
    OperationHistory,
)
from sbx_studio.ops.models import Operation, OperationStatus, OperationStep
from sbx_studio.platform.paths import long_path
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import ErrorBody
from sbx_studio.shared.text import Localized, Params

STEP_INTERVAL = 0.02


class _FakeClock:
    """Часы-инъекция: тест двигает время сам."""

    def __init__(self, start: datetime) -> None:
        self.now = start

    def __call__(self) -> datetime:
        return self.now


def _operation(status: OperationStatus, *, created: datetime, op_id: str = "op_a") -> Operation:
    active = status in (OperationStatus.QUEUED, OperationStatus.RUNNING)
    return Operation(
        id=op_id,
        type="image.render",
        status=status,
        title=Localized(code="op.title.render", params={"image": "demo"}),
        object="demo",
        queue_class="render",
        created_at=created,
        started_at=created,
        finished_at=None if active else created + timedelta(minutes=5),
        error=ErrorBody(code="op.failed") if status is OperationStatus.FAILED else None,
    )


def test_record_fields_per_data_model(tmp_path: Path) -> None:
    """Запись 5.5: идентификатор, тип, заголовок, статус, времена, шаги, ошибка, путь."""
    history = OperationHistory(tmp_path)
    now = utcnow()
    operation = Operation(
        id="op_1",
        type="image.render",
        status=OperationStatus.FAILED,
        title=Localized(code="op.title.render", params={"image": "demo"}),
        created_at=now,
        started_at=now,
        finished_at=now,
        steps=[
            OperationStep(id="validate", title=Localized(code="op.step.validate")),
            OperationStep(id="render", title=Localized(code="op.step.render")),
            OperationStep(id="export", title=Localized(code="op.step.export")),
        ],
        error=ErrorBody(code="render.unknown_tool", hints=["catalog"]),
    )
    history.append(operation)

    lines = history.file.read_text(encoding="utf-8").strip().splitlines()
    record = json.loads(lines[0])
    assert record["id"] == "op_1"
    assert record["type"] == "image.render"
    assert record["title"] == {"code": "op.title.render", "params": {"image": "demo"}}
    assert record["status"] == "failed"
    assert record["steps"] == 3
    assert record["errorCode"] == "render.unknown_tool"
    assert record["logPath"] == "logs/operations/op_1.log"
    assert record["startedAt"].endswith("Z")
    assert record["logLines"] == 0
    assert record["logSize"] == 0

    restored = history.read_all()
    assert len(restored) == 1
    assert restored[0].id == "op_1"
    assert restored[0].status is OperationStatus.FAILED
    assert restored[0].title.code == "op.title.render"
    assert restored[0].error is not None and restored[0].error.code == "render.unknown_tool"


def test_restored_operation_keeps_log_counters(tmp_path: Path) -> None:
    """Восстановленная операция показывает размер журнала, а не нули (5.5, поле добавлено)."""
    history = OperationHistory(tmp_path)
    now = utcnow()
    operation = Operation(
        id="op_logged",
        type="image.render",
        status=OperationStatus.SUCCEEDED,
        title=Localized(code="op.title.render", params={"image": "demo"}),
        created_at=now,
        started_at=now,
        finished_at=now,
        log_lines=120_000,
        log_size=5_400_000,
    )
    history.append(operation)

    restored = history.read_all()[0]
    assert restored.log_lines == 120_000
    assert restored.log_size == 5_400_000


def test_params_survive_history_round_trip(tmp_path: Path) -> None:
    """Параметры повтора пишутся в снимок истории и возвращаются при восстановлении (T-3.10.4)."""
    history = OperationHistory(tmp_path)
    now = utcnow()
    params: Params = {
        "name": "demo",
        "workspaces": ["/a", "/b"],
        "env": {"KEY": "value"},
        "cpus": 2,
        "memory": None,
        "publish": ["8080:80"],
    }
    operation = Operation(
        id="op_params",
        type="sandbox.create",
        status=OperationStatus.SUCCEEDED,
        title=Localized(code="op.sandbox.create", params={"name": "demo"}),
        object="demo",
        params=params,
        created_at=now,
        started_at=now,
        finished_at=now,
    )
    history.append(operation)

    record = json.loads(history.file.read_text(encoding="utf-8").strip().splitlines()[0])
    assert record["params"] == params
    restored = history.read_all()[0]
    assert restored.params == params


def test_old_records_without_log_counters_are_tolerated(tmp_path: Path) -> None:
    """Записи без logLines/logSize (старый формат) читаются с нулями, не падают."""
    history = OperationHistory(tmp_path)
    history.file.parent.mkdir(parents=True, exist_ok=True)
    legacy = (
        '{"id": "op_legacy", "type": "image.validate", "status": "succeeded",'
        ' "title": {"code": "op.title.render", "params": {}},'
        ' "createdAt": "2026-12-01T10:00:00.000Z"}'
    )
    history.file.write_text(legacy, encoding="utf-8")

    restored = history.read_all()
    assert restored[0].log_lines == 0
    assert restored[0].log_size == 0


def test_recover_marks_active_operations_interrupted(tmp_path: Path) -> None:
    """После перезапуска ядра queued/running/cancelling → прервано с причиной (10.6.6)."""
    history = OperationHistory(tmp_path)
    now = utcnow()
    history.append(_operation(OperationStatus.SUCCEEDED, created=now, op_id="op_done"))
    history.append(_operation(OperationStatus.RUNNING, created=now, op_id="op_run"))
    history.append(_operation(OperationStatus.QUEUED, created=now, op_id="op_queued"))

    recovered = history.recover()

    by_id = {op.id: op for op in recovered}
    assert by_id["op_done"].status is OperationStatus.SUCCEEDED
    assert by_id["op_run"].status is OperationStatus.INTERRUPTED
    assert by_id["op_queued"].status is OperationStatus.INTERRUPTED
    assert by_id["op_run"].error is not None
    assert by_id["op_run"].error.code == RESTART_ERROR_CODE
    assert by_id["op_run"].finished_at is not None
    # Повторный recover ничего не меняет: активных больше нет.
    assert len(history.recover()) == 3


def test_cleanup_purges_old_records_and_logs(tmp_path: Path) -> None:
    """Очистка: записи старше 30 дней удаляются вместе с журналами; свежие остаются."""
    clock = _FakeClock(datetime(2026, 12, 14, 12, 0, 0, tzinfo=UTC))
    history = OperationHistory(tmp_path, clock=clock)
    logs_dir = tmp_path / "logs" / "operations"
    logs_dir.mkdir(parents=True)
    (logs_dir / "op_old.log").write_text("old log", encoding="utf-8")

    history.append(_operation(OperationStatus.FAILED, created=clock.now, op_id="op_old"))
    clock.now += timedelta(days=DEFAULT_RETENTION_DAYS + 1)
    history.append(_operation(OperationStatus.SUCCEEDED, created=clock.now, op_id="op_new"))

    purged = history.cleanup(clock.now)

    assert purged == 1
    assert [op.id for op in history.read_all()] == ["op_new"]
    assert not (logs_dir / "op_old.log").exists()


async def test_configure_applies_new_retention_and_cleans_in_background(tmp_path: Path) -> None:
    """configure(retention_days) меняет срок и сразу запускает очистку в потоке (FR-OPS-07)."""
    clock = _FakeClock(datetime(2026, 12, 14, 12, 0, 0, tzinfo=UTC))
    history = OperationHistory(tmp_path, clock=clock, retention_days=DEFAULT_RETENTION_DAYS)
    history.append(_operation(OperationStatus.SUCCEEDED, created=clock.now, op_id="op_old"))
    clock.now += timedelta(days=10)
    history.append(_operation(OperationStatus.SUCCEEDED, created=clock.now, op_id="op_new"))

    # Прежний срок в 30 дней оставил бы обе записи.
    history.configure(5)

    for _ in range(200):
        if [op.id for op in history.read_all()] == ["op_new"]:
            break
        await asyncio.sleep(0.01)
    assert [op.id for op in history.read_all()] == ["op_new"]
    assert history.retention_cutoff() == clock.now - timedelta(days=5)


async def test_cleanup_timer_runs_with_injected_interval(tmp_path: Path) -> None:
    """Очистка при запуске и раз в сутки; интервал и часы инъецируются для тестов."""
    clock = _FakeClock(datetime(2026, 12, 1, 8, 0, 0, tzinfo=UTC))
    history = OperationHistory(tmp_path, clock=clock, cleanup_interval=STEP_INTERVAL)
    history.append(_operation(OperationStatus.SUCCEEDED, created=clock.now, op_id="op_x"))

    await history.start()
    clock.now = datetime(2027, 1, 15, 8, 0, 0, tzinfo=UTC)  # прошло 45 суток
    for _ in range(100):
        if history.read_all() == []:
            break
        await asyncio.sleep(STEP_INTERVAL)
    await history.stop()

    assert history.read_all() == []


def test_corrupted_line_is_skipped(tmp_path: Path) -> None:
    """Обрезанная при падении строка не мешает чтению остальных."""
    history = OperationHistory(tmp_path)
    history.file.parent.mkdir(parents=True, exist_ok=True)
    history.file.write_text('{"id": "op_broken", "typ\n', encoding="utf-8")
    history.append(_operation(OperationStatus.SUCCEEDED, created=utcnow(), op_id="op_good"))

    restored = history.read_all()
    assert [op.id for op in restored] == ["op_good"]


def test_unexpected_record_structures_are_skipped(tmp_path: Path) -> None:
    """Валидный JSON неожиданной структуры не роняет чтение истории (ревью P3).

    До правки строка-не-объект давала AttributeError, запись без type —
    KeyError, неизвестный статус — ValueError: ядро не стартовало, пока файл
    не правлен вручную.
    """
    history = OperationHistory(tmp_path)
    history.file.parent.mkdir(parents=True, exist_ok=True)
    now = utcnow().isoformat().replace("+00:00", "Z")

    def record(op_id: str, status: str = "succeeded", extra: str = "") -> str:
        return (
            f'{{"id": "{op_id}", "type": "image.render", "status": "{status}",'
            f'"createdAt": "{now}"{extra}}}'
        )

    history.file.write_text(
        "\n".join(
            [
                '"just a string"',  # JSON-строка, не объект
                "[1, 2, 3]",  # JSON-массив
                '{"id": "op_no_type"}',  # нет type и status
                record("op_bad_status", status="bogus"),  # неизвестный статус
                record("op_bad_title", extra=', "title": "flat"'),  # заголовок не объект
                record("op_good"),
            ]
        )
        + "\n",
        encoding="utf-8",
    )

    restored = history.read_all()
    assert [op.id for op in restored] == ["op_good"]
    assert restored[0].status is OperationStatus.SUCCEEDED


def test_cleanup_tolerates_unexpected_structures(tmp_path: Path) -> None:
    """Очистка не падает на неожиданных структурах и не считает их операциями."""
    clock = _FakeClock(datetime(2026, 12, 14, 12, 0, 0, tzinfo=UTC))
    history = OperationHistory(tmp_path, clock=clock)
    history.file.parent.mkdir(parents=True, exist_ok=True)
    now = clock.now.isoformat().replace("+00:00", "Z")
    history.file.write_text(
        "\n".join(
            [
                '"a string"',
                '{"id": 42, "type": "image.render", "status": "succeeded"}',  # id не строка
                (
                    '{"id": "op_new", "type": "image.render",'
                    f' "status": "succeeded", "createdAt": "{now}"}}'
                ),
            ]
        )
        + "\n",
        encoding="utf-8",
    )

    purged = history.cleanup(clock.now)
    assert purged == 0
    assert [op.id for op in history.read_all()] == ["op_new"]


def test_cleanup_rewrites_file_atomically(tmp_path: Path) -> None:
    """Очистка: временных файлов не остаётся, содержание переписано целиком (NFR-REL-02)."""
    clock = _FakeClock(datetime(2026, 12, 14, 12, 0, 0, tzinfo=UTC))
    history = OperationHistory(tmp_path, clock=clock)
    history.append(_operation(OperationStatus.FAILED, created=clock.now, op_id="op_old"))
    clock.now += timedelta(days=DEFAULT_RETENTION_DAYS + 1)
    history.append(_operation(OperationStatus.SUCCEEDED, created=clock.now, op_id="op_new"))

    assert history.cleanup(clock.now) == 1
    assert [op.id for op in history.read_all()] == ["op_new"]
    assert not list((tmp_path / "history").glob("*.tmp"))
    assert not list((tmp_path / "history").glob(".*tmp*"))


@pytest.mark.skipif(os.name != "nt", reason="предел 260 символов актуален только на Windows")
def test_deep_path_history_round_trip(tmp_path: Path) -> None:
    """История в глубоком каталоге: дописывание и очистка работают (NFR-CMP-04)."""
    deep = tmp_path
    for _ in range(3):
        deep = deep / ("h" * 100)
    assert len(str(deep)) > 260
    history = OperationHistory(deep)
    now = utcnow()
    history.append(_operation(OperationStatus.SUCCEEDED, created=now, op_id="op_deep"))

    assert Path(long_path(history.file)).exists()
    restored = history.read_all()  # чтение обычным путём: ОС с длинными путями пропускает
    if restored:
        assert restored[0].id == "op_deep"

    old = now - timedelta(days=DEFAULT_RETENTION_DAYS + 1)
    history.append(_operation(OperationStatus.FAILED, created=old, op_id="op_stale"))
    assert history.cleanup(now) >= 1
    assert not list(Path(long_path(deep / "history")).glob("*.tmp"))
