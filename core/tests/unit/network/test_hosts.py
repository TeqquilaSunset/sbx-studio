"""Эффективный список хостов образа совпадает с allow в kit.yaml (FR-NET-01)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from ruamel.yaml import YAML

from sbx_studio.library.models import Image, NetworkGroup, Provider
from sbx_studio.network.hosts import effective_hosts
from sbx_studio.render.ports import GroupSource, ProviderSource

CASES = Path(__file__).resolve().parents[2] / "golden" / "render" / "cases"
_loader = YAML(typ="safe", pure=True)


def _load(path: Path) -> Any:
    with path.open("rb") as handle:
        return _loader.load(handle)


def _case_names() -> list[str]:
    return sorted(item.name for item in CASES.iterdir() if (item / "input").is_dir())


def _allowed_in_kit(case: str) -> list[str]:
    document = _load(CASES / case / "expected" / "kit.yaml")
    for capability in document["capabilities"]:
        if capability["type"] == "com.docker.sandbox/network-policy@1":
            allow: list[str] = capability["config"]["runtime"]["allow"]
            return allow
    raise AssertionError(f"{case}: no network policy capability")


def _inputs(case: str) -> tuple[Image, list[GroupSource], ProviderSource | None]:
    input_dir = CASES / case / "input"
    image = Image.model_validate(_load(input_dir / "image.yaml"))
    groups: list[GroupSource] = []
    for path in sorted((input_dir / "groups").glob("*.yaml")):
        groups.append(GroupSource(path.stem, NetworkGroup.model_validate(_load(path))))
    provider: ProviderSource | None = None
    for path in sorted((input_dir / "providers").glob("*.yaml")):
        provider = ProviderSource(path.stem, Provider.model_validate(_load(path)))
        break
    return image, groups, provider


@pytest.mark.parametrize("case", _case_names())
def test_effective_hosts_equal_render_allow(case: str) -> None:
    image, groups, provider = _inputs(case)
    hosts = effective_hosts(image, groups, provider=provider)
    assert [entry.host for entry in hosts] == _allowed_in_kit(case)


@pytest.mark.parametrize("case", _case_names())
def test_effective_hosts_are_unique_and_sorted(case: str) -> None:
    image, groups, provider = _inputs(case)
    hosts = [entry.host for entry in effective_hosts(image, groups, provider=provider)]
    assert hosts == sorted(dict.fromkeys(hosts))


def test_sources_and_refs_are_reported() -> None:
    image, groups, provider = _inputs("opencode_tools")
    entries = {entry.host: entry for entry in effective_hosts(image, groups, provider=provider)}
    assert entries["github.com:443"].source == "group"
    assert entries["github.com:443"].ref == "github"
    assert entries["corp.example.local:443"].source == "allow"
    assert entries["corp.example.local:443"].ref == "network.allow"
    assert entries["localhost:4097"].source == "hostService"
    assert entries["localhost:4097"].ref == "network.hostServices"


def test_provider_host_service_and_recipe_sources() -> None:
    image, groups, provider = _inputs("opencode_minimal")
    entries = {entry.host: entry for entry in effective_hosts(image, groups, provider=provider)}
    assert entries["localhost:1234"].source == "hostService"
    assert entries["localhost:1234"].ref == "provider:lmstudio"

    shell = Image.model_validate(
        {
            "schema": 1,
            "title": "Shell with node",
            "version": "0.1.0",
            "agent": {"kind": "shell"},
            "tools": ["node"],
        }
    )
    recipe_entries = {entry.host: entry for entry in effective_hosts(shell, [])}
    assert recipe_entries["registry.npmjs.org:443"].source == "allow"
    assert recipe_entries["registry.npmjs.org:443"].ref == "tool:node"
