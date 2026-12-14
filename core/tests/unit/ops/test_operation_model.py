from datetime import UTC, datetime

from sbx_studio.ops.models import (
    ACTIVE_STATUSES,
    EventEnvelope,
    LogLevel,
    LogLine,
    LogPage,
    Operation,
    OperationStatus,
    OperationStep,
    Progress,
    StepStatus,
    new_operation_id,
)
from sbx_studio.shared.problems import ErrorBody
from sbx_studio.shared.text import Localized

STAMP = datetime(2026, 12, 14, 10, 11, 12, 401000, tzinfo=UTC)


def _operation() -> Operation:
    return Operation(
        id="op_abc",
        type="image.render",
        status=OperationStatus.RUNNING,
        title=Localized(code="op.title.render", params={"image": "demo"}),
        object="demo",
        queue_class="render",
        created_at=STAMP,
        started_at=STAMP,
        steps=[
            OperationStep(
                id="validate",
                title=Localized(code="op.step.validate"),
                status=StepStatus.RUNNING,
                started_at=STAMP,
            )
        ],
        progress=Progress(done=10, total=100, unit="bytes", rate=2.5),
        cancellable=True,
        log_size=2048,
        log_lines=40,
    )


def test_operation_is_camel_case_with_milliseconds() -> None:
    data = _operation().model_dump(mode="json", by_alias=True)

    assert data["createdAt"] == "2026-12-14T10:11:12.401Z"
    assert data["queueClass"] == "render"
    assert data["steps"][0]["startedAt"] == "2026-12-14T10:11:12.401Z"
    assert data["steps"][0]["title"] == {"code": "op.step.validate", "params": {}}
    assert data["progress"] == {"done": 10, "total": 100, "unit": "bytes", "rate": 2.5}
    assert data["logLines"] == 40
    assert data["finishedAt"] is None
    assert data["error"] is None


def test_operation_round_trip_from_wire_format() -> None:
    wire = _operation().model_dump(mode="json", by_alias=True)

    restored = Operation.model_validate(wire)

    assert restored == _operation()


def test_failed_operation_carries_error_body() -> None:
    operation = _operation().model_copy(
        update={
            "status": OperationStatus.FAILED,
            "finished_at": STAMP,
            "error": ErrorBody(
                code="render.unknown_tool", params={"tool": "go"}, hints=["catalog"]
            ),
        }
    )

    data = operation.model_dump(mode="json", by_alias=True)

    assert data["error"]["code"] == "render.unknown_tool"
    assert data["error"]["params"] == {"tool": "go"}


def test_status_groups_do_not_overlap_and_cover_all() -> None:
    assert not ACTIVE_STATUSES & {
        OperationStatus.SUCCEEDED,
        OperationStatus.FAILED,
        OperationStatus.INTERRUPTED,
    }
    assert OperationStatus.CANCELLING in ACTIVE_STATUSES
    assert len(list(OperationStatus)) == 6


def test_log_line_and_page() -> None:
    page = LogPage(
        lines=[
            LogLine(line=1, ts=STAMP, stream="stderr", level=LogLevel.ERROR, text="boom"),
            LogLine(line=2, ts=STAMP, text="ok"),
        ],
        next=3,
    )

    data = page.model_dump(mode="json", by_alias=True)

    assert data["lines"][0] == {
        "line": 1,
        "ts": "2026-12-14T10:11:12.401Z",
        "stream": "stderr",
        "level": "error",
        "text": "boom",
    }
    assert data["lines"][1]["stream"] == "stdout"
    assert data["next"] == 3


def test_event_envelope() -> None:
    event = EventEnvelope(
        seq=18422,
        ts=STAMP,
        kind="op.log",
        op="op_abc",
        data={"line": 120, "stream": "stdout", "text": "…", "level": "info"},
    )

    assert event.model_dump(mode="json", by_alias=True) == {
        "seq": 18422,
        "ts": "2026-12-14T10:11:12.401Z",
        "kind": "op.log",
        "op": "op_abc",
        "data": {"line": 120, "stream": "stdout", "text": "…", "level": "info"},
    }


def test_operation_ids_are_unique_and_prefixed() -> None:
    ids = {new_operation_id() for _ in range(100)}

    assert len(ids) == 100
    assert all(item.startswith("op_") and len(item) == 35 for item in ids)
