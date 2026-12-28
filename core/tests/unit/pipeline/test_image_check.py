"""Повтор проверок без пересборки — операция `image.check` (T-3.9.9, FR-IMG-12)."""

from __future__ import annotations

import asyncio
import time
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.pipeline.ports import BuilderPort
from sbx_studio.pipeline.service import PipelineService
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber

from .fakes import FakeRender, StubBuilder, StubClient, as_client, make_engine, make_image


def make_service(
    tmp_path: Path,
    *,
    client: StubClient | None = None,
    render: FakeRender | None = None,
    with_client: bool = True,
) -> tuple[PipelineService, StubClient, FakeRender]:
    client = client or StubClient()
    render = render or FakeRender(tmp_path / "studio", image=make_image())
    service = PipelineService(
        engine=make_engine(tmp_path),
        render=render,
        client=as_client(client) if with_client else None,
        builder=cast(BuilderPort, StubBuilder()),
        scrubber=SecretScrubber(),
        demo=False,
    )
    return service, client, render


def clear_calls(client: StubClient) -> None:
    client.create_from_template_calls.clear()
    client.checks_calls.clear()
    client.remove_calls.clear()
    client.events.clear()


async def build_report(
    service: PipelineService, *, overrides: dict[str, str] | None = None
) -> None:
    operation = await service.submit_build("demo", tool_overrides=overrides)
    final = await service._engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED


async def test_check_success_updates_report_and_cleans_sandbox(tmp_path: Path) -> None:
    service, client, _ = make_service(tmp_path)
    await build_report(service, overrides={"met": "1.2.3"})
    before = service.report("demo")
    assert before is not None
    clear_calls(client)

    operation = await service.submit_check("demo")
    assert operation.type == "image.check"
    assert operation.object == "demo"
    assert operation.queue_class == "build"
    assert operation.title.code == "op.image.check"
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == ["create", "checks", "cleanup"]
    assert all(step.status is StepStatus.SUCCEEDED for step in final.steps)
    sandbox = final.steps[0].detail["sandbox"]
    assert isinstance(sandbox, str)
    assert sandbox.startswith("sbxstudio-check-demo-")
    assert client.create_from_template_calls == [(sandbox, "docker.io/library/demo:1.0.0")]
    assert client.checks_calls == [(sandbox, "#!/bin/bash\n")]
    assert client.remove_calls == [sandbox]

    report = service.report("demo")
    assert report is not None
    assert report.checked_by == operation.id
    assert report.checked_at is not None
    assert (report.passed, report.failed, report.skipped) == (1, 0, 0)
    assert [item.id for item in report.checks] == ["opencode-version"]
    # Прочие поля отчёта сохранены (сборка и подмена версий).
    assert report.template == before.template
    assert report.built_at == before.built_at
    assert report.operation_id == before.operation_id
    assert report.tool_overrides == {"met": "1.2.3"}
    assert report.source_inputs == before.source_inputs


async def test_check_failure_updates_report_then_raises(tmp_path: Path) -> None:
    service, client, _ = make_service(tmp_path)
    await build_report(service)
    clear_calls(client)
    client.checks = [
        type(client.checks[0])(id="a", status="pass", detail="ok"),
        type(client.checks[0])(id="b", status="fail", detail="boom"),
        type(client.checks[0])(id="c", status="skip", detail="no probe"),
    ]

    operation = await service.submit_check("demo")
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "pipeline.checks_failed"
    assert final.error.params == {"failed": 1, "total": 3}
    assert next(step for step in final.steps if step.id == "checks").status is StepStatus.FAILED
    assert next(step for step in final.steps if step.id == "cleanup").status is StepStatus.SUCCEEDED
    assert len(client.remove_calls) == 1
    report = service.report("demo")
    assert report is not None
    assert report.checked_by == operation.id
    assert (report.passed, report.failed, report.skipped) == (1, 1, 1)
    assert report.template == "docker.io/library/demo:1.0.0"


async def test_submit_check_requires_template_report(tmp_path: Path) -> None:
    service, _, _ = make_service(tmp_path)
    with pytest.raises(CodeError) as caught:
        await service.submit_check("demo")
    body = caught.value.body
    assert body.code == "pipeline.template_missing"
    assert body.params == {"name": "demo"}
    assert body.hints == ["pipeline.hint.build_first"]
    assert service._engine.list() == []

    report = await service.submit_build("demo", template=False)
    await service._engine.wait_terminal(report.id)
    with pytest.raises(CodeError) as caught:
        await service.submit_check("demo")
    assert caught.value.body.code == "pipeline.template_missing"


async def test_submit_check_requires_checks_script(tmp_path: Path) -> None:
    service, _, render = make_service(tmp_path)
    await build_report(service)
    (render.kit_dir("demo") / "checks.sh").unlink()

    with pytest.raises(CodeError) as caught:
        await service.submit_check("demo")
    assert caught.value.body.code == "pipeline.checks_script_missing"
    assert caught.value.body.params == {"name": "demo"}


async def test_submit_check_errors_without_client_and_missing_image(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, _, _ = make_service(tmp_path, with_client=False)
    with pytest.raises(CodeError) as caught:
        await service.submit_check("demo")
    assert caught.value.body.code == "system.no_sbx"

    service2, _, render = make_service(tmp_path / "second")

    def missing(name: str) -> object:
        raise CodeError(ErrorBody(code="render.image_not_found", params={"name": name}))

    monkeypatch.setattr(render, "ensure_image", missing)
    with pytest.raises(CodeError) as caught2:
        await service2.submit_check("ghost")
    assert caught2.value.body.code == "render.image_not_found"


async def test_check_create_failure_cleans_sandbox(tmp_path: Path) -> None:
    service, client, _ = make_service(tmp_path)
    await build_report(service)
    before = service.report("demo")
    clear_calls(client)
    client.create_from_template_error = SbxError(
        "sbx.command_failed", {"exitCode": 1}, "create failed"
    )

    operation = await service.submit_check("demo")
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None and final.error.code == "sbx.command_failed"
    assert next(step for step in final.steps if step.id == "create").status is StepStatus.FAILED
    assert len(client.remove_calls) == 1
    assert service.report("demo") == before


async def test_submit_check_rejects_empty_results(tmp_path: Path) -> None:
    service, client, _ = make_service(tmp_path)
    await build_report(service)
    clear_calls(client)
    client.checks = []

    operation = await service.submit_check("demo")
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None and final.error.code == "pipeline.checks_unexpected"
    report = service.report("demo")
    assert report is not None and report.checked_by is None


async def test_check_waits_in_queue_while_build_runs(tmp_path: Path) -> None:
    service, client, _ = make_service(tmp_path)
    await build_report(service)
    clear_calls(client)
    client.block_build = True

    build = await service.submit_build("demo")
    deadline = time.monotonic() + 4.0
    while not client.build_started.is_set() and time.monotonic() < deadline:
        await asyncio.sleep(0.01)
    assert client.build_started.is_set()

    check = await service.submit_check("demo")

    assert build.status is OperationStatus.RUNNING
    assert check.status is OperationStatus.QUEUED
    assert check.queue_class == "build"
    note = check.steps[-1]
    assert note.id == "queued"
    assert note.title.code == "op.step.queued"
    assert note.title.params["queueClass"] == "build"
    ahead = note.title.params["ahead"]
    assert isinstance(ahead, int) and ahead > 0
    assert client.create_from_template_calls == []

    client.build_release.set()
    assert (await service._engine.wait_terminal(build.id)).status is OperationStatus.SUCCEEDED
    assert (await service._engine.wait_terminal(check.id)).status is OperationStatus.SUCCEEDED
    assert len(client.create_from_template_calls) == 1
