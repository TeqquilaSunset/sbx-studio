"""Общий признак «песочницы нет»: код, демо-отказ, подробность и сырой текст (T-3.13.118)."""

from __future__ import annotations

import pytest

from sbx_studio.shared.problems import ErrorBody, Issue, is_sandbox_not_found


@pytest.mark.parametrize(
    "body",
    [
        ErrorBody(code="sandbox.not_found"),
        ErrorBody(code="sbx.demo_no_record"),
        ErrorBody(
            code="sbx.command_failed",
            details=[Issue(code="cli.sandbox_not_found.cause")],
        ),
    ],
)
def test_is_sandbox_not_found_by_code_or_detail(body: ErrorBody) -> None:
    assert is_sandbox_not_found(body) is True


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("error: sandbox 'demo' not found\n", True),
        ("ERROR: SANDBOX NOT FOUND", True),
        ("error: sandbox 'demo' is stopped", False),
        ("error: not found", False),
        ("error: command failed", False),
        ("", False),
    ],
)
def test_is_sandbox_not_found_by_raw_text(raw: str, expected: bool) -> None:
    body = ErrorBody(code="sbx.command_failed")
    assert is_sandbox_not_found(body, raw) is expected


def test_is_sandbox_not_found_other_error_is_false() -> None:
    body = ErrorBody(code="sbx.timeout", details=[Issue(code="cli.boom.cause")])
    assert is_sandbox_not_found(body, "something else") is False
