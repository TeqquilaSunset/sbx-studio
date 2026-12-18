"""Временная подмена версий инструментов и проверка подмен при сборке (T-3.9.7)."""

from __future__ import annotations

from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.catalogs.models import AssetArch
from sbx_studio.library.models import Image
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.render.operations import RenderService
from sbx_studio.render.render import render_image
from sbx_studio.render.versions import apply_tool_overrides
from sbx_studio.shared.problems import CodeError

from .fakes import FakeLibrary, mini_catalog, resolved_release


def make_image(tools: list[Any]) -> Image:
    return Image.model_validate(
        {
            "schema_version": 1,
            "title": "Demo",
            "version": "1.0.0",
            "agent": {"kind": "shell"},
            "tools": tools,
            "network": {"groups": []},
        }
    )


def test_apply_tool_overrides_preserves_options_and_original() -> None:
    catalog = mini_catalog()
    image = make_image([{"met": {"sdk": "1.0.0"}}, "fake"])

    updated = apply_tool_overrides(image, {"met": "1.2.3"}, catalog=catalog)

    assert updated.tools == [{"met": {"sdk": "1.2.3"}}, "fake"]
    assert image.tools == [{"met": {"sdk": "1.0.0"}}, "fake"]
    plain = apply_tool_overrides(make_image(["met"]), {"met": "1.2.3"}, catalog=catalog)
    assert plain.tools == [{"met": {"sdk": "1.2.3"}}]
    assert apply_tool_overrides(image, {}, catalog=catalog) is image


def test_render_uses_overridden_version_from_metadata() -> None:
    catalog = mini_catalog()
    image = make_image(["met"])
    release = resolved_release(
        "1.2.3",
        "met-1.2.3-linux-x64.tar.gz",
        "aa" * 32,
    )
    updated = apply_tool_overrides(image, {"met": "1.2.3"}, catalog=catalog)

    result = render_image(
        name="demo",
        image=updated,
        catalog=catalog,
        groups=[],
        provider=None,
        certificates=[],
        arch=AssetArch.X64,
        metadata_releases={"met": release},
    )

    assert "met-1.2.3-linux-x64.tar.gz" in result.files["kit.dockerfile"]
    assert (
        result.inputs["image"]
        != render_image(
            name="demo",
            image=image,
            catalog=catalog,
            groups=[],
            provider=None,
            certificates=[],
            arch=AssetArch.X64,
        ).inputs["image"]
    )


def validate_service(image: Image) -> RenderService:
    return RenderService(
        engine=cast(OperationEngine, None),
        library=FakeLibrary(images={"demo": image}),
        catalog=mini_catalog(),
        studio_dir=Path("unused"),
    )


def test_validate_tool_overrides_accepts_metadata_tool() -> None:
    service = validate_service(make_image(["met", "fake"]))
    service.validate_tool_overrides("demo", {"met": "1.2.3"})


def test_validate_tool_overrides_rejects_bad_version() -> None:
    service = validate_service(make_image(["met", "fake"]))
    with pytest.raises(CodeError) as caught:
        service.validate_tool_overrides("demo", {"met": "1.2"})
    body = caught.value.body
    assert body.code == "pipeline.override_invalid"
    assert body.params == {"name": "demo", "tool": "met"}
    assert body.details
    detail = body.details[0]
    assert detail.key == "toolOverrides.met"
    assert detail.code == "tool.version_invalid"
    assert detail.params == {"version": "1.2"}


@pytest.mark.parametrize(
    "overrides",
    [
        {"dotnet": "10.0.405"},
        {"fake": "2.0.0"},
    ],
)
def test_validate_tool_overrides_rejects_unknown_or_fixed_tool(
    overrides: dict[str, str],
) -> None:
    service = validate_service(make_image(["met", "fake"]))
    with pytest.raises(CodeError) as caught:
        service.validate_tool_overrides("demo", overrides)
    assert caught.value.body.code == "pipeline.override_invalid"
    assert caught.value.body.details[0].code == "tool.version_invalid"


def test_validate_tool_overrides_requires_image() -> None:
    service = validate_service(make_image([]))
    with pytest.raises(CodeError) as caught:
        service.validate_tool_overrides("ghost", {"met": "1.2.3"})
    assert caught.value.body.code == "render.image_not_found"
