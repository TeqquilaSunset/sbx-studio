"""Тесты render.json: структура, порядок, стабильность хешей (T-1.6.2)."""

from __future__ import annotations

import hashlib
import json
import re

from sbx_studio.library.models import Image
from sbx_studio.render.manifest import MANIFEST_SCHEMA_VERSION, build_manifest, manifest_bytes
from sbx_studio.render.render import render_image

from .fakes import mini_catalog


def make_image(**extra: object) -> Image:
    return Image.model_validate(
        {
            "schema_version": 1,
            "title": "t",
            "version": "1.0.0",
            "agent": {"kind": "opencode"},
            "tools": ["fake"],
            "server": {"port": 4096},
            **extra,
        }
    )


def test_manifest_structure_is_stable() -> None:
    """render.json: версия схемы, входы, выходы с хешами, ассеты по целям."""
    result = render_image(
        name="demo",
        image=make_image(),
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[],
    )
    manifest = build_manifest(result)

    assert manifest["schemaVersion"] == MANIFEST_SCHEMA_VERSION
    assert manifest["image"] == {"name": "demo"}
    inputs = manifest["inputs"]
    assert re.fullmatch(r"[0-9a-f]{64}", inputs["image"])
    assert inputs["arch"] == "x64"
    assert re.fullmatch(r"[0-9a-f]{64}", inputs["catalog"])
    assert set(inputs["groups"]) == set()
    assert inputs["provider"] is None
    assert inputs["certificates"] == {}
    outputs = manifest["outputs"]
    assert list(outputs) == sorted(outputs)
    assert set(outputs) == set(result.files)
    for path, sha in outputs.items():
        expected = hashlib_sha256(result.files[path])
        assert sha == expected
    assert list(manifest["assets"]) == sorted(manifest["assets"], key=lambda a: a["target"])
    asset = manifest["assets"][0]
    assert set(asset) == {"target", "url", "digest", "algorithm", "size"}


def hashlib_sha256(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def test_manifest_reflects_input_change() -> None:
    """Изменение входа (переменная образа) меняет хеш входа image."""
    first = build_manifest(
        render_image(
            name="demo",
            image=make_image(),
            catalog=mini_catalog(),
            groups=[],
            provider=None,
            certificates=[],
        )
    )
    second = build_manifest(
        render_image(
            name="demo",
            image=make_image(env={"A": "1"}),
            catalog=mini_catalog(),
            groups=[],
            provider=None,
            certificates=[],
        )
    )
    assert first["inputs"]["image"] != second["inputs"]["image"]


def test_manifest_bytes_deterministic() -> None:
    """Байты манифеста: UTF-8, завершающий перевод строки, повтор — те же."""
    result = render_image(
        name="demo",
        image=make_image(),
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[],
    )
    first = manifest_bytes(build_manifest(result))
    second = manifest_bytes(build_manifest(result))
    assert first == second
    assert first.endswith(b"\n")
    assert b"\r" not in first
    json.loads(first.decode("utf-8"))
