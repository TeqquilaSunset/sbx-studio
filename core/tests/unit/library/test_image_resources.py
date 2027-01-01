"""Рекомендуемые ресурсы образа `resources` (5.2.5): модель, проверка и круг YAML."""

from __future__ import annotations

from pathlib import Path
from typing import Any, cast

import pytest
from pydantic import ValidationError

from sbx_studio.library.models import Image, ImageResources
from sbx_studio.library.service import LibraryService
from sbx_studio.library.validate import validate_document
from sbx_studio.library.yaml_io import load_bytes, new_map
from sbx_studio.store.settings import SettingsStore


def image_document(resources: dict[str, Any] | None) -> dict[str, Any]:
    document: dict[str, Any] = {
        "schema": 1,
        "title": "App",
        "version": "1.0.0",
        "agent": {"kind": "shell"},
    }
    if resources is not None:
        document["resources"] = resources
    return document


def test_image_resources_model_fields_and_limits() -> None:
    assert ImageResources(cpus=2).model_dump(by_alias=True, exclude_none=True) == {"cpus": 2}
    assert ImageResources(memory="4g").model_dump(by_alias=True, exclude_none=True) == {
        "memory": "4g"
    }
    both = ImageResources(cpus=4, memory="8g")
    assert both.cpus == 4 and both.memory == "8g"

    with pytest.raises(ValidationError, match="resources needs cpus or memory"):
        ImageResources()
    with pytest.raises(ValidationError):
        ImageResources(cpus=0)
    with pytest.raises(ValidationError):
        ImageResources.model_validate({"cpus": 2, "other": "x"})


def test_image_resources_in_document_validation() -> None:
    valid = image_document({"cpus": 2, "memory": "4g"})
    assert validate_document("image", "app", new_map(valid)) == []
    only_memory = image_document({"memory": "2g"})
    assert validate_document("image", "app", new_map(only_memory)) == []

    empty = validate_document("image", "app", new_map(image_document({})))
    assert [issue.code for issue in empty] == ["schema.field_invalid"]
    assert "resources needs cpus or memory" in str(empty[0].params["message"])

    zero = validate_document("image", "app", new_map(image_document({"cpus": 0})))
    assert [issue.code for issue in zero] == ["schema.field_invalid"]
    assert zero[0].key == "resources.cpus" or zero[0].key == "resources"


def test_image_resources_yaml_roundtrip_in_library(tmp_path: Path) -> None:
    service = LibraryService(SettingsStore(tmp_path / "settings.json"))
    service.create_library(tmp_path / "lib", "Lib")
    bound = service.current()

    document = image_document({"cpus": 3, "memory": "6g"})
    bound.write_document("image", "resources-demo", document, None)

    path = bound.root / "images" / "resources-demo.yaml"
    text = path.read_text(encoding="utf-8")
    assert "resources:" in text
    assert "cpus: 3" in text
    assert "memory: 6g" in text

    node, _ = load_bytes(path.read_bytes())
    assert validate_document("image", "resources-demo", node) == []
    saved = cast(Image, bound.read_document("image", "resources-demo").model)
    assert saved.resources is not None
    assert saved.resources.cpus == 3 and saved.resources.memory == "6g"

    rewritten = bound.write_document(
        "image",
        "resources-demo",
        image_document({"cpus": 3, "memory": "6g"}),
        bound.read_document("image", "resources-demo").hash,
    )
    assert cast(Image, rewritten.model).resources == saved.resources
