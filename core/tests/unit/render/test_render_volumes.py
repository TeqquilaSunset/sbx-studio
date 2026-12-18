"""Тома образа в дескрипторе кита (T-3.7.3, FR-VOL-01): capability volume@1."""

from __future__ import annotations

from typing import Any

from ruamel.yaml import YAML

from sbx_studio.library.models import (
    Image,
    ImageAgent,
    ImageNetwork,
    ImageServer,
    ImageVolume,
)
from sbx_studio.render.render import render_image
from sbx_studio.render.validate import validate_kit

from .fakes import mini_catalog

VOLUME_CAPABILITY = "com.docker.sandbox/volume@1"


def _image(**overrides: object) -> Image:
    fields: dict[str, object] = {
        "schema_version": 1,
        "title": "Mini test",
        "version": "1.0.0",
        "agent": ImageAgent(kind="opencode"),
        "network": ImageNetwork(),
        "server": ImageServer(port=4096),
    }
    fields.update(overrides)
    return Image.model_validate(fields)


def _descriptor(image: Image) -> dict[str, Any]:
    result = render_image(
        name="mini",
        image=image,
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[],
    )
    assert validate_kit(result) == []
    loaded: Any = YAML(typ="safe", pure=True).load(result.files["kit.yaml"])
    assert isinstance(loaded, dict)
    return loaded


def test_volumes_become_capabilities_in_image_order() -> None:
    descriptor = _descriptor(
        _image(
            volumes=[
                ImageVolume(path="/home/agent/.local/share/opencode", size="2g", mode="0755"),
                ImageVolume(path="/home/agent/.cache/opencode", tmpfs=True),
                ImageVolume(path="/srv/data"),
            ]
        )
    )
    capabilities = descriptor["capabilities"]
    assert [cap["type"] for cap in capabilities[:2]] == [
        "com.docker.sandbox/sbx@1",
        "com.docker.sandbox/network-policy@1",
    ]
    volume_caps = [cap for cap in capabilities if cap["type"] == VOLUME_CAPABILITY]
    assert volume_caps == [
        {
            "type": VOLUME_CAPABILITY,
            "config": {
                "path": "/home/agent/.local/share/opencode",
                "size": "2g",
                "mode": "0755",
            },
        },
        {
            "type": VOLUME_CAPABILITY,
            "config": {"path": "/home/agent/.cache/opencode", "tmpfs": True},
        },
        {
            "type": VOLUME_CAPABILITY,
            "config": {"path": "/srv/data"},
        },
    ]


def test_image_without_volumes_keeps_old_capabilities() -> None:
    descriptor = _descriptor(_image())
    assert [cap["type"] for cap in descriptor["capabilities"]] == [
        "com.docker.sandbox/sbx@1",
        "com.docker.sandbox/network-policy@1",
    ]


def test_volumes_render_is_deterministic() -> None:
    image = _image(volumes=[ImageVolume(path="/srv/data", size="1g", tmpfs=False)])
    first = render_image(
        name="mini", image=image, catalog=mini_catalog(), groups=[], provider=None, certificates=[]
    )
    second = render_image(
        name="mini", image=image, catalog=mini_catalog(), groups=[], provider=None, certificates=[]
    )
    assert first.files == second.files
