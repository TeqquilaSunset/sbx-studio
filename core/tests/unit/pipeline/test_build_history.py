"""История сборок: разбор записей, сокрытие путей и ошибки (T-3.5.4, FR-IMG-18)."""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.pipeline.history import (
    DEMO_BUILD_REFS,
    BuildHistoryService,
)
from sbx_studio.platform.builder import BuilderManager
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import MASK, SecretScrubber

REF_A = "a" * 24
REF_B = "b" * 24
REF_C = "c" * 24
HOME = Path.home()


def with_home(*parts: str) -> str:
    return str(HOME.joinpath(*parts))


def inspect_payload(
    ref: str,
    *,
    context: str | None = None,
    status: str = "Completed",
    duration_ns: int = 14_700_000_000,
) -> dict[str, Any]:
    if context is None:
        context = with_home("project", ".studio", "images", "demo", "kit")
    return {
        "Name": "kit/kit.yaml",
        "Ref": ref,
        "Context": context,
        "Platform": "linux/amd64",
        "StartedAt": "2026-12-15T10:00:00Z",
        "CompletedAt": "2026-12-15T10:00:14.7Z",
        "Duration": duration_ns,
        "Status": status,
        "NumCompletedSteps": 17,
        "NumTotalSteps": 17,
        "NumCachedSteps": 5,
        "Materials": [
            {"URI": "docker/sandbox-kit:3", "Digests": ["sha256:aaa"]},
        ],
        "Attachments": [
            {"Digest": "sha256:bbb", "Type": "image-manifest"},
        ],
    }


class FakeBuilder:
    """Подделка BuilderManager: ответы истории, вызовы и ошибки."""

    def __init__(self) -> None:
        self.ls_entries: list[dict[str, Any]] = []
        self.inspects: dict[str, dict[str, Any]] = {}
        self.log_text = "build log\n"
        self.trace_text = '{"resourceSpans": []}'
        self.errors: dict[str, Exception] = {}
        self.calls: list[tuple[str, str | None]] = []
        self.exported: list[tuple[str, Path]] = []
        self.active = 0
        self.max_active = 0
        self.lock = threading.Lock()
        self.inspect_delay = 0.0

    def history_ls(self) -> list[dict[str, Any]]:
        self.calls.append(("ls", None))
        self._raise("ls")
        return list(self.ls_entries)

    def history_inspect(self, ref: str) -> dict[str, Any]:
        self.calls.append(("inspect", ref))
        if self.inspect_delay:
            with self.lock:
                self.active += 1
                self.max_active = max(self.max_active, self.active)
            time.sleep(self.inspect_delay)
            with self.lock:
                self.active -= 1
        self._raise("inspect")
        if ref not in self.inspects:
            raise CodeError(
                ErrorBody(
                    code="builder.inspect_failed",
                    params={"exitCode": 1, "reason": "not_found"},
                )
            )
        return dict(self.inspects[ref])

    def history_logs(self, ref: str) -> str:
        self.calls.append(("logs", ref))
        self._raise("logs")
        return self.log_text

    def history_trace(self, ref: str) -> str:
        self.calls.append(("trace", ref))
        self._raise("trace")
        return self.trace_text

    def history_export(self, ref: str, output: Path) -> None:
        self.calls.append(("export", ref))
        self._raise("export")
        self.exported.append((ref, output))
        output.write_text("exported", encoding="utf-8")

    def history_rm(self, ref: str) -> None:
        self.calls.append(("rm", ref))
        self._raise("rm")

    def _raise(self, operation: str) -> None:
        error = self.errors.get(operation)
        if error is not None:
            raise error


def make_service(builder: FakeBuilder) -> BuildHistoryService:
    return BuildHistoryService(cast(BuilderManager, builder), SecretScrubber(), demo=False)


def test_list_records_parses_inspect_and_detects_image(tmp_path: Path) -> None:
    builder = FakeBuilder()
    builder.ls_entries = [{"ref": REF_A}, {"ref": REF_B}, {"ref": REF_C}]
    builder.inspects = {
        REF_A: inspect_payload(REF_A),
        REF_B: inspect_payload(
            REF_B, context=with_home("project", ".studio", "images", "other", "kit")
        ),
        REF_C: inspect_payload(REF_C, context=""),
    }
    service = make_service(builder)

    records = service.list_records(limit=2)

    assert [record.ref for record in records] == [REF_A, REF_B]
    first = records[0]
    assert first.image == "demo"
    assert first.name == "kit/kit.yaml"
    assert first.status == "completed"
    assert first.started_at == "2026-12-15T10:00:00Z"
    assert first.completed_at == "2026-12-15T10:00:14.7Z"
    assert first.duration_sec == 14.7
    assert (first.steps_completed, first.steps_total, first.steps_cached) == (17, 17, 5)
    assert records[1].image == "other"
    assert {call for call in builder.calls if call[0] == "inspect"} == {
        ("inspect", REF_A),
        ("inspect", REF_B),
    }
    assert service.list_records(limit=0) == []


def test_list_records_normalizes_prefixed_refs_from_live_builder() -> None:
    """Живой `history ls` отдаёт `ref` вида `sbx-studio/sbx-studio0/<id>`."""
    builder = FakeBuilder()
    builder.ls_entries = [
        {"ref": f"sbx-studio/sbx-studio0/{REF_A}", "name": "kit/kit.yaml"},
        {"ref": f" sbx-studio/sbx-studio0/{REF_B} ", "name": "kit/kit.yaml"},
        {"ref": "sbx-studio/sbx-studio0/BAD-REF", "name": "kit/kit.yaml"},
    ]
    builder.inspects = {
        REF_A: inspect_payload(REF_A),
        REF_B: inspect_payload(REF_B),
    }
    service = make_service(builder)

    records = service.list_records()

    assert [record.ref for record in records] == [REF_A, REF_B]
    assert {call for call in builder.calls if call[0] == "inspect"} == {
        ("inspect", REF_A),
        ("inspect", REF_B),
    }
    # Подробная запись по голому id работает; префикс по-прежнему не принимается.
    assert service.record(REF_A).ref == REF_A
    with pytest.raises(CodeError) as caught:
        service.record(f"sbx-studio/sbx-studio0/{REF_A}")
    assert caught.value.body.code == "build.not_found"


def test_list_records_uses_list_entry_when_inspect_of_one_fails() -> None:
    builder = FakeBuilder()
    builder.ls_entries = [
        {
            "ref": f"sbx-studio/sbx-studio0/{REF_A}",
            "name": "kit/kit.yaml",
            "status": "Completed",
            "created_at": "2026-12-15T10:00:00Z",
            "completed_at": "2026-12-15T10:00:14.7Z",
            "duration": 14_700_000_000,
            "completed_steps": 17,
            "total_steps": 17,
            "cached_steps": 5,
        },
        {"ref": f"sbx-studio/sbx-studio0/{REF_B}"},
    ]
    # REF_A в inspects нет: сборщик отвечает builder.inspect_failed/not_found.
    builder.inspects = {REF_B: inspect_payload(REF_B)}
    service = make_service(builder)

    records = service.list_records()

    assert [record.ref for record in records] == [REF_A, REF_B]
    fallback = records[0]
    assert fallback.name == "kit/kit.yaml"
    assert fallback.status == "completed"
    assert fallback.started_at == "2026-12-15T10:00:00Z"
    assert fallback.completed_at == "2026-12-15T10:00:14.7Z"
    assert fallback.duration_sec == 14.7
    assert (fallback.steps_completed, fallback.steps_total, fallback.steps_cached) == (17, 17, 5)
    assert records[1].image == "demo"


def test_list_records_does_not_hide_builder_infrastructure_errors() -> None:
    builder = FakeBuilder()
    builder.ls_entries = [{"ref": REF_A}]
    builder.errors["inspect"] = CodeError(
        ErrorBody(code="builder.daemon_unreachable", params={"reason": "timeout"})
    )
    service = make_service(builder)

    with pytest.raises(CodeError) as caught:
        service.list_records()
    assert caught.value.body.code == "builder.daemon_unreachable"


def test_record_detail_parses_platform_materials_and_masks_context() -> None:
    builder = FakeBuilder()
    builder.inspects = {REF_A: inspect_payload(REF_A)}
    service = make_service(builder)

    detail = service.record(REF_A)

    assert detail.image == "demo"
    assert detail.platform == ["linux/amd64"]
    assert [(item.uri, item.digests) for item in detail.materials] == [
        ("docker/sandbox-kit:3", ["sha256:aaa"])
    ]
    assert [(item.digest, item.type) for item in detail.attachments] == [
        ("sha256:bbb", "image-manifest")
    ]
    assert detail.context is not None
    assert detail.context.startswith("%USERPROFILE%")
    assert str(HOME) not in detail.context
    assert str(HOME) not in detail.model_dump_json()


def test_list_records_uses_at_most_four_workers() -> None:
    builder = FakeBuilder()
    refs = [f"{index:024x}" for index in range(1, 11)]
    builder.ls_entries = [{"ref": ref} for ref in refs]
    builder.inspects = {ref: inspect_payload(ref) for ref in refs}
    builder.inspect_delay = 0.03
    service = make_service(builder)

    records = service.list_records(limit=10)

    assert len(records) == 10
    assert 1 < builder.max_active <= 4


def test_status_normalization_and_missing_fields() -> None:
    builder = FakeBuilder()
    builder.inspects = {
        REF_A: {"Ref": REF_A, "Status": "Canceled"},
        REF_B: {"Ref": REF_B, "Status": "failed"},
    }
    builder.ls_entries = [
        {
            "ref": REF_A,
            "name": "kit/kit.yaml",
            "created_at": "2026-12-15T10:00:00Z",
            "completed_steps": "4",
            "cached_steps": 1,
        },
        {"ref": REF_B},
    ]
    service = make_service(builder)

    records = service.list_records()

    assert records[0].status == "canceled"
    assert records[0].started_at == "2026-12-15T10:00:00Z"
    assert records[0].steps_completed == 4 and records[0].steps_cached == 1
    assert records[1].status == "error"
    assert records[0].image is None


def test_log_and_trace_hide_home_and_secrets() -> None:
    builder = FakeBuilder()
    secret = "sk-history-SECRET-0123456789abcdef"
    scrubber = SecretScrubber()
    assert scrubber.register(secret)
    builder.log_text = f"step 1 {HOME}\\project\\kit {secret}\n"
    builder.trace_text = json.dumps({"path": str(HOME / "project"), "token": secret})
    service = BuildHistoryService(cast(BuilderManager, builder), scrubber, demo=False)

    log = service.log(REF_A)
    trace = service.trace(REF_A)

    assert str(HOME) not in log and secret not in log
    assert "%USERPROFILE%" in log and MASK in log
    assert str(HOME) not in trace and secret not in trace
    assert "%USERPROFILE%" in trace
    parsed = json.loads(trace)
    assert parsed["token"] == MASK
    assert parsed["path"].startswith("%USERPROFILE%")


def test_errors_are_classified(tmp_path: Path) -> None:
    builder = FakeBuilder()
    builder.inspects = {REF_A: inspect_payload(REF_A)}
    service = make_service(builder)

    with pytest.raises(CodeError) as caught:
        service.record("bad-ref")
    assert caught.value.body.code == "build.not_found"
    assert builder.calls == []

    with pytest.raises(CodeError) as caught:
        service.record(REF_B)
    assert caught.value.body.code == "build.not_found"

    builder.errors["ls"] = CodeError(
        ErrorBody(code="builder.docker_missing", params={"reason": "FileNotFoundError"})
    )
    with pytest.raises(CodeError) as caught:
        service.list_records()
    assert caught.value.body.code == "builder.docker_missing"

    builder.errors["trace"] = ValueError("bad trace")
    with pytest.raises(CodeError) as caught:
        service.trace(REF_A)
    assert caught.value.body.code == "build.history_failed"

    no_builder = BuildHistoryService(None, SecretScrubber(), demo=False)
    with pytest.raises(CodeError) as caught:
        no_builder.list_records()
    assert caught.value.body.code == "builder.docker_missing"


def test_export_checks_destination_and_creates_file(tmp_path: Path) -> None:
    builder = FakeBuilder()
    service = make_service(builder)
    missing = tmp_path / "no-such-folder"

    with pytest.raises(CodeError) as caught:
        service.export(REF_A, str(missing))
    assert caught.value.body.code == "build.destination_invalid"
    assert builder.calls == []

    with pytest.raises(CodeError) as caught:
        service.export(REF_A, "relative/folder")
    assert caught.value.body.code == "build.destination_invalid"
    assert caught.value.body.params == {"path": "relative/folder"}
    assert builder.calls == []

    output = service.export(REF_A, str(tmp_path))
    expected = tmp_path / f"{REF_A}.ddbuild"
    assert output == str(expected)
    assert expected.is_file()
    assert builder.exported == [(REF_A, expected)]

    builder.errors["export"] = ValueError("export failed")
    with pytest.raises(CodeError) as caught:
        service.export(REF_B, str(tmp_path))
    assert caught.value.body.code == "build.history_failed"
    assert not (tmp_path / f"{REF_B}.ddbuild").exists()


def test_remove_validates_ref_and_calls_builder() -> None:
    builder = FakeBuilder()
    service = make_service(builder)
    service.remove(REF_A)
    assert ("rm", REF_A) in builder.calls
    with pytest.raises(CodeError) as caught:
        service.remove("UPPER-REF")
    assert caught.value.body.code == "build.not_found"


def test_demo_mode_has_three_stub_records(tmp_path: Path) -> None:
    service = BuildHistoryService(None, SecretScrubber(), demo=True)

    records = service.list_records()
    assert len(records) == 3
    assert [record.ref for record in records] == list(DEMO_BUILD_REFS)
    assert all(len(record.ref) == 24 for record in records)
    assert len(service.list_records(limit=2)) == 2
    detail = service.record(records[0].ref)
    assert detail.image == "opencode"
    assert detail.context is not None and detail.context.startswith("%USERPROFILE%")
    assert (
        "log" in service.log(records[0].ref).lower()
        or "build" in service.log(records[0].ref).lower()
    )
    parsed = json.loads(service.trace(records[0].ref))
    assert parsed["record"] == records[0].ref

    output = service.export(records[0].ref, str(tmp_path))
    assert (tmp_path / f"{records[0].ref}.ddbuild").is_file()
    assert output.endswith(".ddbuild")
    service.remove(records[0].ref)

    with pytest.raises(CodeError) as caught:
        service.record("validref000000000000000000")
    assert caught.value.body.code == "build.not_found"
