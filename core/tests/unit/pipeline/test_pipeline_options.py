"""Сборка с подменами версий и без шаблона (T-3.9.7, T-3.9.8)."""

from __future__ import annotations

from pathlib import Path
from typing import cast

import pytest

from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.pipeline.ports import BuilderPort
from sbx_studio.pipeline.service import PipelineService
from sbx_studio.render.sources import SourceInputs
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.scrubber import SecretScrubber

from .fakes import FakeRender, StubBuilder, StubClient, as_client, make_engine, make_image


def make_service(
    tmp_path: Path,
    *,
    client: StubClient | None = None,
    render: FakeRender | None = None,
) -> tuple[PipelineService, StubClient, FakeRender]:
    client = client or StubClient()
    render = render or FakeRender(tmp_path / "studio", image=make_image())
    service = PipelineService(
        engine=make_engine(tmp_path),
        render=render,
        client=as_client(client),
        builder=cast(BuilderPort, StubBuilder()),
        scrubber=SecretScrubber(),
        demo=False,
    )
    return service, client, render


async def test_build_with_tool_overrides_records_calls_and_report(tmp_path: Path) -> None:
    service, client, render = make_service(tmp_path)
    source = SourceInputs(
        image="image-hash",
        groups={"opencode": "group-hash"},
        provider=None,
        certificates={},
    )
    render.source_inputs_value = source
    original = render.image.model_dump()

    operation = await service.submit_build("demo", tool_overrides={"met": "1.2.3"})
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert render.override_checks == [("demo", {"met": "1.2.3"})]
    assert render.render_overrides == [{"met": "1.2.3"}]
    assert client.template_save_calls
    assert render.image.model_dump() == original
    report = service.report("demo")
    assert report is not None
    assert report.tool_overrides == {"met": "1.2.3"}
    assert report.source_inputs == source
    assert report.template_skipped is False
    assert report.template == "docker.io/library/demo:1.0.0"
    assert report.checked_at is None and report.checked_by is None


async def test_build_with_overrides_marks_divergence_in_report(tmp_path: Path) -> None:
    image = make_image().model_copy(update={"tools": ["dotnet"]})
    render = FakeRender(tmp_path / "studio", image=image)
    service, _, render = make_service(tmp_path, render=render)
    current = render.source_inputs("demo")

    operation = await service.submit_build("demo", tool_overrides={"dotnet": "10.0.404"})
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    report = service.report("demo")
    assert report is not None
    assert report.tool_overrides == {"dotnet": "10.0.404"}
    assert report.source_inputs is not None
    assert report.source_inputs.image != current.image
    assert report.source_inputs.groups == current.groups
    assert report.source_inputs.provider == current.provider
    assert report.source_inputs.certificates == current.certificates


async def test_build_without_overrides_writes_empty_dict(tmp_path: Path) -> None:
    service, _, render = make_service(tmp_path)
    render.source_inputs_value = SourceInputs(
        image="only-image", groups={}, provider=None, certificates={}
    )

    operation = await service.submit_build("demo")
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert render.override_checks == []
    assert render.render_overrides == [None]
    report = service.report("demo")
    assert report is not None
    assert report.tool_overrides == {}
    assert report.source_inputs is not None and report.source_inputs.image == "only-image"


async def test_submit_build_rejects_invalid_overrides_before_queue(tmp_path: Path) -> None:
    service, _, render = make_service(tmp_path)
    error = CodeError(
        ErrorBody(
            code="pipeline.override_invalid",
            params={"name": "demo", "tool": "met"},
            details=[
                Issue(
                    key="toolOverrides.met",
                    code="tool.version_invalid",
                    params={"version": "1.2"},
                )
            ],
        )
    )
    render.override_error = error

    with pytest.raises(CodeError) as caught:
        await service.submit_build("demo", tool_overrides={"met": "1.2"})

    assert caught.value.body.code == "pipeline.override_invalid"
    assert caught.value.body.params == {"name": "demo", "tool": "met"}
    assert caught.value.body.details[0].code == "tool.version_invalid"
    assert service._engine.list() == []


async def test_build_without_template_skips_step_and_writes_report_once(tmp_path: Path) -> None:
    service, client, _ = make_service(tmp_path)

    operation = await service.submit_build("demo", template=False)
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    template_step = next(step for step in final.steps if step.id == "template")
    assert template_step.status is StepStatus.SKIPPED
    assert template_step.detail == {"skipped": "no_template"}
    assert client.stop_calls == []
    assert client.template_save_calls == []
    assert len(client.remove_calls) == 1
    report = service.report("demo")
    assert report is not None
    assert report.template is None
    assert report.template_skipped is True
    assert report.tool_overrides == {}
    assert report.source_inputs is not None
    log = service._engine.logs.read_text(operation.id)
    assert log.count("build report written for image demo") == 1


def test_check_sandbox_name_shape() -> None:
    name = PipelineService.check_sandbox_name("Demo-Image", "op_abcdef123456")
    assert name == "sbxstudio-check-demo-image-123456"
    assert len(name) <= 63
    assert PipelineService.sandbox_name("Demo", "op_abcdef123456").startswith(
        "sbxstudio-build-demo-"
    )
