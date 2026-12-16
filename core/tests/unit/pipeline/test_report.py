"""Отчёт о сборке: путь, чтение/запись и переживание повторного рендера."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

from sbx_studio.library.models import Image
from sbx_studio.pipeline.models import BuildReport
from sbx_studio.pipeline.service import PipelineService
from sbx_studio.render.operations import RenderService
from sbx_studio.sbx.commands.build import CheckResult
from sbx_studio.shared.scrubber import SecretScrubber

from ..render.fakes import FakeFetcher, FakeLibrary, mini_catalog
from .fakes import FakeRender, make_engine


def make_report(template: str | None = "docker.io/library/demo:1.0.0") -> BuildReport:
    return BuildReport(
        image="demo",
        version="1.0.0",
        built_at=datetime(2026, 12, 16, 10, 0, 0, tzinfo=UTC),
        operation_id="op_abcdef0123456789",
        duration_sec=12.5,
        kit_tag="kit-abcdef012345",
        template=template,
        checks=[
            CheckResult(id="opencode-version", status="pass", detail="opencode v2.5.1"),
            CheckResult(id="group.github", status="skip", detail="no probe"),
        ],
        passed=1,
        failed=0,
        skipped=1,
        sandbox="sbxstudio-build-demo-456789",
    )


def make_service(tmp_path: Path, render: object) -> PipelineService:
    return PipelineService(
        engine=make_engine(tmp_path),
        render=render,  # type: ignore[arg-type]
        client=None,
        builder=None,
        scrubber=SecretScrubber(),
        demo=True,
    )


def test_report_missing_returns_none(tmp_path: Path) -> None:
    render = FakeRender(tmp_path / "studio")
    service = make_service(tmp_path, render)

    assert service.report("demo") is None
    assert service.report("bad/name") is None


def test_report_roundtrip_and_camel_case(tmp_path: Path) -> None:
    render = FakeRender(tmp_path / "studio")
    service = make_service(tmp_path, render)
    report = make_report()

    service.write_report(report)

    path = render.report_path("demo")
    assert path.is_file()
    stored = json.loads(path.read_text(encoding="utf-8"))
    assert stored["builtAt"] == "2026-12-16T10:00:00.000Z"
    assert stored["operationId"] == "op_abcdef0123456789"
    assert stored["durationSec"] == 12.5
    assert stored["kitTag"] == "kit-abcdef012345"
    assert stored["template"] == "docker.io/library/demo:1.0.0"
    assert stored["checks"][0] == {
        "id": "opencode-version",
        "status": "pass",
        "detail": "opencode v2.5.1",
    }
    assert stored["passed"] == 1 and stored["failed"] == 0 and stored["skipped"] == 1
    assert stored["sandbox"] == "sbxstudio-build-demo-456789"

    loaded = service.report("demo")
    assert loaded == report


def test_report_with_null_template_roundtrips(tmp_path: Path) -> None:
    render = FakeRender(tmp_path / "studio")
    service = make_service(tmp_path, render)

    service.write_report(make_report(template=None))

    loaded = service.report("demo")
    assert loaded is not None and loaded.template is None


async def test_report_survives_rerender(tmp_path: Path) -> None:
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
    service = make_service(tmp_path, render)

    first = await render.submit_render("demo")
    assert (await engine.wait_terminal(first.id)).status.value == "succeeded"
    service.write_report(make_report())
    report_path = render.kit_dir("demo").parent / "report.json"
    assert report_path.is_file()

    second = await render.submit_render("demo")
    assert (await engine.wait_terminal(second.id)).status.value == "succeeded"

    assert report_path.is_file()
    loaded = service.report("demo")
    assert loaded is not None
    assert loaded.template == "docker.io/library/demo:1.0.0"
    assert (render.kit_dir("demo") / "render.json").is_file()
