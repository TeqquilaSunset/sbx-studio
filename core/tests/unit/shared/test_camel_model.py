from datetime import UTC, datetime, timedelta, timezone

import pytest
from pydantic import ValidationError

from sbx_studio.shared.models import CamelModel, UtcDateTime, format_utc
from sbx_studio.shared.problems import ErrorBody, Issue
from sbx_studio.shared.text import Localized


class _Sample(CamelModel):
    created_at: UtcDateTime
    max_count: int = 0


def test_json_uses_camel_case_and_milliseconds() -> None:
    sample = _Sample(created_at=datetime(2026, 12, 14, 10, 11, 12, 401000, tzinfo=UTC))

    data = sample.model_dump(mode="json", by_alias=True)

    assert data == {"createdAt": "2026-12-14T10:11:12.401Z", "maxCount": 0}


def test_both_name_styles_are_accepted() -> None:
    from_camel = _Sample.model_validate({"createdAt": "2026-12-14T10:11:12Z", "maxCount": 3})
    from_snake = _Sample.model_validate({"created_at": "2026-12-14T10:11:12Z", "max_count": 3})

    assert from_camel.max_count == from_snake.max_count == 3


def test_unknown_field_is_rejected() -> None:
    with pytest.raises(ValidationError):
        _Sample.model_validate({"createdAt": "2026-12-14T10:11:12Z", "extra": 1})


def test_naive_datetime_is_rejected() -> None:
    with pytest.raises(ValidationError):
        _Sample(created_at=datetime(2026, 12, 14, 10, 11, 12))


def test_format_utc_converts_offset() -> None:
    value = datetime(2026, 12, 14, 13, 11, 12, 5000, tzinfo=timezone(timedelta(hours=3)))

    assert format_utc(value) == "2026-12-14T10:11:12.005Z"


def test_localized_and_error_body_keep_codes() -> None:
    body = ErrorBody(
        code="library.file_changed",
        params={"path": "images/demo.yaml"},
        technical="hash mismatch",
        details=[Issue(file="images/demo.yaml", line=3, code="schema.type", hint="open_source")],
        hints=["reload_or_merge"],
    )

    data = body.model_dump(mode="json", by_alias=True)
    text = Localized(code="op.title.render", params={"image": "demo"})

    assert data["details"][0]["hint"] == "open_source"
    assert text.model_dump(mode="json", by_alias=True) == {
        "code": "op.title.render",
        "params": {"image": "demo"},
    }
