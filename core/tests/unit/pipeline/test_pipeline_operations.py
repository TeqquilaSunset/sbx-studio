"""Операция image.build на настоящем двигателе операций (T-2.3.3, T-2.3.5).

Клиент sbx, сборщик и рендер — заглушки: проверяются шаги, отчёт, очистка,
отмена, живой журнал, тег кита по digest и демо-имитация с FakeSbx.
"""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import cast

from sbx_studio.library.models import Image
from sbx_studio.ops.engine import OperationContext
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.pipeline.ports import BuilderPort
from sbx_studio.pipeline.service import PipelineService
from sbx_studio.platform.builder import BuilderState
from sbx_studio.render.operations import RenderService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import SandboxInfo, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized

from ..render.fakes import FakeFetcher, FakeLibrary, mini_catalog
from .fakes import (
    FakeRender,
    StubBuilder,
    StubClient,
    as_client,
    make_engine,
)


def make_service(
    tmp_path: Path,
    *,
    demo: bool = False,
    client: StubClient | None = None,
    builder: StubBuilder | None = None,
    render: FakeRender | None = None,
) -> tuple[PipelineService, StubClient, StubBuilder, FakeRender]:
    client = client or StubClient()
    builder = builder or StubBuilder()
    render = render or FakeRender(tmp_path / "studio")
    service = PipelineService(
        engine=make_engine(tmp_path),
        render=render,
        client=as_client(client),
        builder=cast(BuilderPort, builder),
        scrubber=SecretScrubber(),
        demo=demo,
    )
    return service, client, builder, render


async def wait_event(event: object, timeout: float = 4.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if event.is_set():  # type: ignore[attr-defined]
            return
        await asyncio.sleep(0.01)
    raise AssertionError("event was not set in time")


async def wait_log(service: PipelineService, op_id: str, needle: str, timeout: float = 4.0) -> str:
    engine = service._engine
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        text = engine.logs.read_text(op_id)
        if needle in text:
            return text
        await asyncio.sleep(0.01)
    raise AssertionError(f"log never contained {needle!r}: {engine.logs.read_text(op_id)!r}")


async def test_build_success_all_steps_report_and_cleanup(tmp_path: Path) -> None:
    service, client, builder, render = make_service(tmp_path)

    operation = await service.submit_build("demo")
    assert operation.type == "image.build"
    assert operation.object == "demo"
    assert operation.queue_class == "build"
    assert operation.title.code == "op.image.build"
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == [
        "builder",
        "load",
        "resolve",
        "render",
        "assets",
        "write",
        "verify",
        "build",
        "checks",
        "template",
    ]
    assert all(step.status is StepStatus.SUCCEEDED for step in final.steps)
    build_step = next(step for step in final.steps if step.id == "build")
    assert build_step.detail["kitTag"] == "kit-abcdef012345"
    template_step = next(step for step in final.steps if step.id == "template")
    assert template_step.detail == {"template": "docker.io/library/demo:1.0.0"}

    sandbox = client.build_calls[0][0]
    assert client.build_calls == [
        (sandbox, str(render.kit_dir("demo")), {"BUILDX_BUILDER": "sbx-studio"})
    ]
    assert builder.ensure_calls == 1
    assert render.render_calls == ["demo"]
    assert client.template_save_calls == [(sandbox, "demo:1.0.0", None)]
    assert client.stop_calls == [sandbox]
    assert client.events.index("stop_sandbox") < client.events.index("template_save")
    assert client.remove_calls == [sandbox]

    report = service.report("demo")
    assert report is not None
    assert render.report_path("demo").is_file()
    assert report.image == "demo"
    assert report.version == "1.0.0"
    assert report.operation_id == operation.id
    assert report.kit_tag == "kit-abcdef012345"
    assert report.template == "docker.io/library/demo:1.0.0"
    assert report.sandbox == sandbox
    assert report.duration_sec >= 0
    assert report.passed == 1 and report.failed == 0 and report.skipped == 0
    assert [item.id for item in report.checks] == ["opencode-version"]

    log = service._engine.logs.read_text(operation.id)
    assert "building image demo in sandbox" in log
    assert str(render.kit_dir("demo")) not in log
    assert "build report written for image demo" in log


async def test_checks_failure_writes_report_without_template(tmp_path: Path) -> None:
    service, client, _, render = make_service(tmp_path)
    client.checks = [
        type(client.checks[0])(id="a", status="pass", detail="ok"),
        type(client.checks[0])(id="b", status="fail", detail="boom"),
        type(client.checks[0])(id="c", status="skip", detail="no probe"),
    ]

    operation = await service.submit_build("demo")
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "pipeline.checks_failed"
    assert final.error.params == {"failed": 1, "total": 3}
    checks_step = next(step for step in final.steps if step.id == "checks")
    assert checks_step.status is StepStatus.FAILED
    assert checks_step.detail == {"passed": 1, "failed": 1, "skipped": 1}
    assert client.template_save_calls == []
    assert client.stop_calls == []
    assert len(client.remove_calls) == 1

    report = service.report("demo")
    assert report is not None
    assert render.report_path("demo").is_file()
    assert report.template is None
    assert report.failed == 1
    assert report.passed == 1 and report.skipped == 1


async def test_checks_without_results_fail_with_checks_unexpected(tmp_path: Path) -> None:
    service, client, _, render = make_service(tmp_path)
    client.checks = []

    operation = await service.submit_build("demo")
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "pipeline.checks_unexpected"
    assert not render.report_path("demo").exists()
    assert client.template_save_calls == []
    assert len(client.remove_calls) == 1


async def test_cancel_during_build_interrupts_and_cleans_up(tmp_path: Path) -> None:
    client = StubClient()
    client.wait_cancel = True
    service, client, _, render = make_service(tmp_path, client=client)

    operation = await service.submit_build("demo")
    await wait_event(client.build_started)
    service._engine.cancel(operation.id)
    final = await service._engine.wait_terminal(operation.id, timeout=5.0)

    assert final.status is OperationStatus.INTERRUPTED
    assert final.error is not None
    assert final.error.code == "op.cancelled"
    assert client.cancel_active_calls >= 1
    assert len(client.remove_calls) == 1
    assert client.template_save_calls == []
    assert not render.report_path("demo").exists()


async def test_builder_failure_fails_with_builder_code(tmp_path: Path) -> None:
    builder = StubBuilder(
        BuilderState(
            name="sbx-studio",
            exists=False,
            running=False,
            error=Localized(code="builder.daemon_unreachable"),
        )
    )
    service, client, builder, render = make_service(tmp_path, builder=builder)

    operation = await service.submit_build("demo")
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "builder.daemon_unreachable"
    builder_step = next(step for step in final.steps if step.id == "builder")
    assert builder_step.status is StepStatus.FAILED
    assert client.build_calls == []
    assert client.remove_calls == []
    assert render.render_calls == []


async def test_missing_checks_script_fails_before_build(tmp_path: Path) -> None:
    render = FakeRender(tmp_path / "studio", write_checks=False)
    service, client, _, _ = make_service(tmp_path, render=render)

    operation = await service.submit_build("demo")
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "pipeline.checks_script_missing"
    assert client.build_calls == []
    assert client.remove_calls == []
    assert render.render_calls == ["demo"]


async def test_kit_tag_resolved_by_image_digest(tmp_path: Path) -> None:
    client = StubClient()
    client.build_outcome = type(client.build_outcome)(kit_tag=None)
    client.inspect_info = SandboxInfo(image_digest="sha256:abc")
    client.templates = [
        TemplateImage(
            repository="docker.io/library/other",
            tag="kit-000000",
            digest="sha256:abc",
        ),
        TemplateImage(
            repository="docker.io/library/sbx-kit-src",
            tag="kit-deadbeef1234",
            digest="sha256:abc",
        ),
    ]
    service, client, _, _ = make_service(tmp_path, client=client)

    operation = await service.submit_build("demo")
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    build_step = next(step for step in final.steps if step.id == "build")
    assert build_step.detail["kitTag"] == "kit-deadbeef1234"
    assert client.inspect_calls == [client.build_calls[0][0]]
    report = service.report("demo")
    assert report is not None and report.kit_tag == "kit-deadbeef1234"


async def test_kit_tag_not_found_logs_warning_and_stores_null(tmp_path: Path) -> None:
    client = StubClient()
    client.build_outcome = type(client.build_outcome)(kit_tag=None)
    client.inspect_info = SandboxInfo(image_digest="sha256:abc")
    client.templates = []
    service, client, _, _ = make_service(tmp_path, client=client)

    operation = await service.submit_build("demo")
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    report = service.report("demo")
    assert report is not None and report.kit_tag is None
    log = service._engine.logs.read_text(operation.id)
    assert "kit tag for image demo not found" in log


async def test_template_failure_keeps_report_with_null_template(tmp_path: Path) -> None:
    client = StubClient()
    client.template_error = SbxError("sbx.command_failed", {"exitCode": 1}, "template save failed")
    service, client, _, _ = make_service(tmp_path, client=client)

    operation = await service.submit_build("demo")
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "sbx.command_failed"
    template_step = next(step for step in final.steps if step.id == "template")
    assert template_step.status is StepStatus.FAILED
    report = service.report("demo")
    assert report is not None and report.template is None
    assert len(client.remove_calls) == 1


async def test_cleanup_failure_logs_warning_and_keeps_success(tmp_path: Path) -> None:
    client = StubClient()
    client.remove_error = SbxError("sbx.command_failed", {"exitCode": 1}, "remove failed")
    service, client, _, _ = make_service(tmp_path, client=client)

    operation = await service.submit_build("demo")
    final = await service._engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    log = service._engine.logs.read_text(operation.id)
    assert "could not remove build sandbox" in log
    assert "warning" in log


async def test_output_streams_into_log_while_command_runs(tmp_path: Path) -> None:
    client = StubClient()
    client.build_lines = [("stdout", "line from build"), ("stderr", "warning from build")]
    client.block_build = True
    service, client, _, _ = make_service(tmp_path, client=client)

    operation = await service.submit_build("demo")
    await wait_event(client.build_started)
    await wait_log(service, operation.id, "line from build")
    current = service._engine.get(operation.id)
    assert current is not None and current.status is OperationStatus.RUNNING

    client.build_release.set()
    final = await service._engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    log = service._engine.logs.read_text(operation.id)
    assert "line from build" in log
    assert "[stderr] warning from build" in log


async def test_build_waits_in_queue_behind_active_render_of_same_image(tmp_path: Path) -> None:
    render = FakeRender(tmp_path / "studio")
    service, client, _, _ = make_service(tmp_path, render=render)
    release = asyncio.Event()

    async def wait_release(ctx: OperationContext) -> None:
        del ctx
        await release.wait()

    render_op = service._engine.submit(
        wait_release,
        type="image.render",
        title=Localized(code="op.image.render", params={"name": "demo"}),
        object="demo",
    )
    assert render_op.status is OperationStatus.RUNNING
    operation = await service.submit_build("demo")
    # Сборка стоит в очереди класса build, пока идёт рендер того же образа.
    assert operation.status is OperationStatus.QUEUED
    note = operation.steps[-1]
    assert note.id == "queued"
    assert note.title.code == "op.step.queued"
    assert note.title.params == {"queueClass": "build", "ahead": 1}
    assert render.render_calls == []
    release.set()
    await service._engine.wait_terminal(render_op.id)
    final = await service._engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert render.render_calls == ["demo"]
    assert client.build_calls


async def test_second_build_waits_in_queue_behind_first(tmp_path: Path) -> None:
    client = StubClient()
    client.block_build = True
    service, client, _, _ = make_service(tmp_path, client=client)

    first = await service.submit_build("demo")
    await wait_event(client.build_started)
    second = await service.submit_build("demo")
    other = await service.submit_build("other")

    assert first.status is OperationStatus.RUNNING
    assert second.status is OperationStatus.QUEUED
    assert other.status is OperationStatus.QUEUED
    second_note = second.steps[-1].title.params
    other_note = other.steps[-1].title.params
    assert second_note["queueClass"] == "build"
    assert other_note["queueClass"] == "build"
    for ahead in (second_note["ahead"], other_note["ahead"]):
        assert isinstance(ahead, int) and ahead > 0
    assert len(client.build_calls) == 1

    client.build_release.set()
    finals = [await service._engine.wait_terminal(op.id) for op in (first, second, other)]
    assert all(final.status is OperationStatus.SUCCEEDED for final in finals)
    assert len(client.build_calls) == 3


async def test_render_waits_in_queue_behind_build_of_same_image(tmp_path: Path) -> None:
    client = StubClient()
    client.block_build = True
    service, client, _, _ = make_service(tmp_path, client=client)

    async def quick(ctx: OperationContext) -> None:
        del ctx

    build = await service.submit_build("demo")
    await wait_event(client.build_started)
    render = service._engine.submit(
        quick,
        type="image.render",
        title=Localized(code="op.image.render", params={"name": "demo"}),
        object="demo",
    )

    assert build.status is OperationStatus.RUNNING
    assert render.status is OperationStatus.QUEUED
    note = render.steps[-1]
    assert note.id == "queued"
    assert note.title.params == {"queueClass": "render", "ahead": 1}

    client.build_release.set()
    assert (await service._engine.wait_terminal(build.id)).status is OperationStatus.SUCCEEDED
    assert (await service._engine.wait_terminal(render.id)).status is OperationStatus.SUCCEEDED


async def test_render_of_other_image_runs_parallel_with_build(tmp_path: Path) -> None:
    client = StubClient()
    client.block_build = True
    service, client, _, _ = make_service(tmp_path, client=client)

    async def quick(ctx: OperationContext) -> None:
        del ctx

    build = await service.submit_build("demo")
    await wait_event(client.build_started)
    render = service._engine.submit(
        quick,
        type="image.render",
        title=Localized(code="op.image.render", params={"name": "other"}),
        object="other",
    )

    assert build.status is OperationStatus.RUNNING
    assert render.status is OperationStatus.RUNNING
    assert (await service._engine.wait_terminal(render.id)).status is OperationStatus.SUCCEEDED
    assert build.status is OperationStatus.RUNNING
    client.build_release.set()
    assert (await service._engine.wait_terminal(build.id)).status is OperationStatus.SUCCEEDED


async def test_render_build_and_check_of_same_image_go_in_order(tmp_path: Path) -> None:
    client = StubClient()
    service, client, _, _ = make_service(tmp_path, client=client)
    first = await service.submit_build("demo")
    assert (await service._engine.wait_terminal(first.id)).status is OperationStatus.SUCCEEDED
    release = asyncio.Event()

    async def active_render(ctx: OperationContext) -> None:
        del ctx
        await release.wait()

    render = service._engine.submit(
        active_render,
        type="image.render",
        title=Localized(code="op.image.render", params={"name": "demo"}),
        object="demo",
    )
    assert render.status is OperationStatus.RUNNING
    check = await service.submit_check("demo")
    build = await service.submit_build("demo")
    assert check.status is OperationStatus.QUEUED
    assert build.status is OperationStatus.QUEUED
    for op in (check, build):
        ahead = op.steps[-1].title.params["ahead"]
        assert isinstance(ahead, int) and ahead > 0

    client.events.clear()
    release.set()
    assert (await service._engine.wait_terminal(render.id)).status is OperationStatus.SUCCEEDED
    assert (await service._engine.wait_terminal(check.id)).status is OperationStatus.SUCCEEDED
    assert (await service._engine.wait_terminal(build.id)).status is OperationStatus.SUCCEEDED
    assert client.events.index("create_from_template") < client.events.index("build_kit")


async def test_demo_build_with_fake_sbx_writes_report(tmp_path: Path) -> None:
    image = Image.model_validate(
        {
            "schema_version": 1,
            "title": "Demo",
            "version": "1.0.0",
            "agent": {"kind": "shell"},
            "network": {"groups": []},
        }
    )
    engine = make_engine(tmp_path)
    render = RenderService(
        engine=engine,
        library=FakeLibrary(images={"demo": image}),
        catalog=mini_catalog(),
        studio_dir=tmp_path / "studio",
        asset_fetcher=FakeFetcher(),
    )
    client = FakeSbx(RecordStore(tmp_path / "records"), sleep=lambda _: None)
    service = PipelineService(
        engine=engine,
        render=render,
        client=cast(SbxApi, client),
        builder=None,
        scrubber=SecretScrubber(),
        demo=True,
    )

    operation = await service.submit_build("demo")
    final = await engine.wait_terminal(operation.id, timeout=10.0)

    assert final.status is OperationStatus.SUCCEEDED
    builder_step = next(step for step in final.steps if step.id == "builder")
    assert builder_step.status is StepStatus.SKIPPED
    assert builder_step.detail == {"demo": True}
    report = service.report("demo")
    assert report is not None
    on_disk = json.loads(
        (render.kit_dir("demo").parent / "report.json").read_text(encoding="utf-8")
    )
    assert on_disk["image"] == "demo"
    assert report.template == "docker.io/library/demo:1.0.0"
    assert report.kit_tag == "kit-demo0000demo"
    assert len(report.checks) == 11
    assert (report.passed, report.failed, report.skipped) == (8, 0, 3)
    assert report.sandbox.startswith("sbxstudio-build-demo-")
    log = engine.logs.read_text(operation.id)
    assert "KITS building…" in log
    assert str(render.kit_dir("demo")) not in log
