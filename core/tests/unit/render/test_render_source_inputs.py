"""Хеши состава образа `source_inputs` равны входам эталонного рендера (FR-IMG-17)."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import pytest
from golden.render.cases import CASES_DIR, case_names
from ruamel.yaml import YAML

from sbx_studio.library.models import Image, NetworkGroup, Provider
from sbx_studio.render.ports import CertificateSource, GroupSource, ProviderSource
from sbx_studio.render.sources import hash_model, source_inputs

_loader = YAML(typ="safe", pure=True)


def _load(path: Path) -> Any:
    with path.open("rb") as handle:
        return _loader.load(handle)


def _case_inputs(
    name: str,
) -> tuple[
    Image,
    list[GroupSource],
    ProviderSource | None,
    list[CertificateSource],
]:
    input_dir = CASES_DIR / name / "input"
    image = Image.model_validate(_load(input_dir / "image.yaml"))
    groups = [
        GroupSource(path.stem, NetworkGroup.model_validate(_load(path)))
        for path in sorted((input_dir / "groups").glob("*.yaml"))
    ]
    provider: ProviderSource | None = None
    for path in sorted((input_dir / "providers").glob("*.yaml")):
        provider = ProviderSource(path.stem, Provider.model_validate(_load(path)))
        break
    certificates: list[CertificateSource] = []
    certs_dir = input_dir / "certs"
    if certs_dir.is_dir():
        for path in sorted(certs_dir.glob("*.pem")):
            certificates.append(
                CertificateSource(
                    path.stem,
                    hashlib.sha256(path.read_bytes()).hexdigest(),
                    path=path,
                )
            )
    return image, groups, provider, certificates


@pytest.mark.parametrize("name", case_names())
def test_source_inputs_match_render_manifest(name: str) -> None:
    image, groups, provider, certificates = _case_inputs(name)
    expected = json.loads((CASES_DIR / name / "expected" / "render.json").read_text("utf-8"))
    inputs = expected["inputs"]

    sources = source_inputs(
        image=image,
        groups=groups,
        provider=provider,
        certificates=certificates,
    )

    assert sources.image == inputs["image"]
    assert sources.groups == inputs["groups"]
    assert sources.provider == inputs["provider"]
    assert sources.certificates == inputs["certificates"]


def test_hash_model_ignores_empty_volumes() -> None:
    """Образ без томов: хеш равен хешу модели без поля volumes (FR-IMG-17)."""
    image = Image.model_validate(
        {
            "schema": 1,
            "title": "Без томов",
            "version": "0.1.0",
            "agent": {"kind": "opencode"},
            "volumes": [],
        }
    )
    payload = image.model_dump(mode="json", by_alias=True)
    payload.pop("volumes")
    payload.pop("resources")
    expected = hashlib.sha256(
        json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode(
            "utf-8"
        )
    ).hexdigest()

    assert hash_model(image) == expected


def test_hash_model_includes_non_empty_volumes() -> None:
    """Образ с томом: состав меняется вместе с томом (FR-VOL-01)."""
    data: dict[str, Any] = {
        "schema": 1,
        "title": "С томом",
        "version": "0.1.0",
        "agent": {"kind": "opencode"},
    }
    without = Image.model_validate(data)
    with_volume = Image.model_validate(
        {**data, "volumes": [{"path": "/home/agent/.local/share/opencode", "size": "2g"}]}
    )

    assert hash_model(with_volume) != hash_model(without)


def test_hash_model_ignores_unset_resources_and_includes_set_resources() -> None:
    """Незаданные ресурсы хеш не меняют, заданные — меняют (5.2.5, FR-IMG-17)."""
    data: dict[str, Any] = {
        "schema": 1,
        "title": "Ресурсы",
        "version": "0.1.0",
        "agent": {"kind": "opencode"},
    }
    without = Image.model_validate(data)
    with_empty_field = Image.model_validate({**data, "resources": None})
    with_resources = Image.model_validate({**data, "resources": {"cpus": 2, "memory": "4g"}})

    assert hash_model(without) == hash_model(with_empty_field)
    assert hash_model(with_resources) != hash_model(without)
