"""Терпимость парсеров (NFR-REL-05): лишние и отсутствующие поля, мусор, неверные типы."""

from __future__ import annotations

import pytest

from sbx_studio.sbx.models import DiagnoseSummary, VersionInfo
from sbx_studio.sbx.parsers import (
    SbxError,
    parse_diagnose,
    parse_kit_builder_status,
    parse_sandboxes,
    parse_version,
)


def test_unknown_fields_are_skipped() -> None:
    payload = {
        "client": {"version": "v0.56.0", "revision": "abc", "build_id": "1", "future_field": 42},
        "server": {"state": "running", "extra": {"deep": True}},
    }

    info = parse_version(payload)

    assert info.client.version == "v0.56.0"
    assert info.server.state == "running"


def test_missing_fields_get_defaults() -> None:
    info = parse_version({})

    assert info.client.version == ""
    assert info.server.state == "unknown"


def test_wrong_field_types_read_as_missing() -> None:
    payload = {"client": {"version": 12345}, "server": {"state": None}}

    info = parse_version(payload)

    assert info.client.version == ""
    assert info.server.state == "unknown"


def test_wrong_top_level_shape_raises_with_raw() -> None:
    with pytest.raises(SbxError) as excinfo:
        parse_version(["not", "an", "object"], raw="raw fragment")

    assert excinfo.value.body.code == "sbx.parse_failed"
    assert excinfo.value.raw == "raw fragment"
    assert excinfo.value.body.params["got"] == "list"


def test_null_top_level_is_empty() -> None:
    info = parse_version(None)

    assert info == VersionInfo()


def test_diagnose_summary_reads_keyword_alias() -> None:
    report = parse_diagnose({"summary": {"pass": 3, "warn": 1, "fail": 0, "skip": 2}, "checks": []})

    assert report.summary == DiagnoseSummary.model_validate(
        {"pass": 3, "warn": 1, "fail": 0, "skip": 2}
    )
    assert report.summary.passed == 3
    assert report.summary.model_dump(by_alias=True)["pass"] == 3


def test_diagnose_summary_wrong_types_read_as_zero() -> None:
    """P4: неверный тип поля сводки не даёт сырой ValidationError."""
    report = parse_diagnose({"summary": {"pass": "many", "warn": None, "fail": 1.5, "skip": []}})

    assert report.summary.passed == 0
    assert report.summary.warn == 0
    assert report.summary.fail == 0
    assert report.summary.skip == 0


def test_diagnose_skips_non_object_checks() -> None:
    report = parse_diagnose({"checks": [{"id": "a"}, "garbage", 42, None]})

    assert [check.id for check in report.checks] == ["a"]


def test_kit_builder_status_text_is_parsed() -> None:
    text = (
        "  Builder:       sbx-kit-builder (stopped)\n"
        "  Created:       1d ago\n"
        "  Build cache:   engine store volume; `sbx kit builder rm` reclaims it\n"
        "  Builder kit:   docker.io/docker/sbx-kit-builder:1\n"
        "  Kit registry:  127.0.0.1:5411 — reachable\n"
    )

    status = parse_kit_builder_status(text)

    assert status.builder_name == "sbx-kit-builder"
    assert status.state == "stopped"
    assert status.created_age == "1d ago"
    assert status.builder_kit == "docker.io/docker/sbx-kit-builder:1"
    assert status.kit_registry == "127.0.0.1:5411 — reachable"
    assert status.registry_reachable is True
    assert status.raw == text


def test_kit_builder_status_garbage_keeps_raw() -> None:
    status = parse_kit_builder_status("something unreadable\n")

    assert status.raw == "something unreadable\n"
    assert status.builder_name is None
    assert status.state is None


def test_kit_builder_status_unreachable_is_not_reachable() -> None:
    """P5: «unreachable» — это не «reachable» (точное слово после разделителя)."""
    status = parse_kit_builder_status("Kit registry:  127.0.0.1:5411 — unreachable\n")

    assert status.registry_reachable is False

    reachable = parse_kit_builder_status("Kit registry:  127.0.0.1:5411 — reachable\n")
    assert reachable.registry_reachable is True


def test_kit_builder_status_reachable_with_hyphen_minus() -> None:
    """Разделитель — и тире, и дефис-минус."""
    status = parse_kit_builder_status("Kit registry:  registry.local:5000 - reachable\n")

    assert status.registry_reachable is True


def test_parse_json_garbage_raises_with_fragment() -> None:
    from sbx_studio.sbx.parsers import parse_json

    with pytest.raises(SbxError) as excinfo:
        parse_json("{not json", what="ls")

    assert excinfo.value.body.code == "sbx.parse_failed"
    assert "{" in excinfo.value.raw


def test_raw_fragment_is_truncated_in_params_but_kept_on_error() -> None:
    from sbx_studio.sbx.parsers import RAW_FRAGMENT_LIMIT, raw_fragment

    long = "x" * (RAW_FRAGMENT_LIMIT + 500)
    fragment = raw_fragment(long)

    assert len(fragment) == RAW_FRAGMENT_LIMIT + 1  # плюс многоточие
    assert fragment.endswith("…")


def test_sbx_error_body_carries_truncated_output() -> None:
    from sbx_studio.sbx.parsers import RAW_FRAGMENT_LIMIT, raw_fragment
    from sbx_studio.shared.problems import ErrorBody

    raw = "error: failed\n"
    short = SbxError("sbx.command_failed", {"exitCode": 1}, raw=raw, exit_code=1)
    assert short.body.output == raw
    assert short.raw == raw

    long = "y" * (RAW_FRAGMENT_LIMIT + 500)
    error = SbxError("sbx.command_failed", {"exitCode": 1}, raw=long, exit_code=1)
    assert error.raw == long  # полный вывод остаётся на исключении
    assert error.body.output == raw_fragment(long)
    assert len(error.body.output) == RAW_FRAGMENT_LIMIT + 1
    assert error.body.output.endswith("…")

    # Ошибка не из CLI вывода не несёт.
    assert ErrorBody(code="op.failed").output == ""


def test_parse_sandboxes_reads_cpus_memory_and_memory_mib() -> None:
    sandboxes = parse_sandboxes(
        [
            {
                "name": "builder",
                "id": "id-1",
                "agent": "sbx-kit-builder",
                "status": "stopped",
                "cpus": 4,
                "memory": "8192m",
                "memory_mib": 8192,
            },
            {
                "name": "old",
                "id": "id-2",
                "agent": "shell",
                "status": "running",
            },
        ]
    )

    assert sandboxes[0].cpus == 4
    assert sandboxes[0].memory == "8192m"
    assert sandboxes[0].memory_mib == 8192
    assert sandboxes[1].cpus is None
    assert sandboxes[1].memory is None
    assert sandboxes[1].memory_mib is None
