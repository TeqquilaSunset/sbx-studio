"""Юнит-тесты refs.py: обратные ссылки между файлами библиотеки."""

from __future__ import annotations

from sbx_studio.library.models import Image, Provider, Store
from sbx_studio.library.refs import collect_references


def make_image(**overrides: object) -> Image:
    data = {
        "schema": 1,
        "title": "App",
        "version": "1.0.0",
        "agent": {"kind": "opencode"},
        "network": {"groups": ["main", "extra"]},
        "certificates": ["corp-ca"],
        "provider": "corp",
        "tools": ["python", {"dotnet": {"sdk": "10.0.405"}}],
    }
    data.update(overrides)
    return Image.model_validate(data)


def make_provider(**overrides: object) -> Provider:
    data = {
        "schema": 1,
        "title": "Corp",
        "endpoint": "https://ai.local",
        "network": {"groups": ["main"]},
        "certificates": ["corp-ca"],
    }
    data.update(overrides)
    return Provider.model_validate(data)


def make_store(**overrides: object) -> Store:
    data = {
        "schema": 1,
        "title": "Main",
        "kind": "oci",
        "endpoint": "reg.local:5000",
        "namespace": "lib",
        "auth": {"method": "anonymous"},
        "ca": "corp-ca",
    }
    data.update(overrides)
    return Store.model_validate(data)


def test_group_references_from_image_and_provider() -> None:
    index = collect_references({"app": make_image()}, {"corp": make_provider()}, {})
    assert {ref.file for ref in index.group_referencers("main")} == {
        "images/app.yaml",
        "providers/corp.yaml",
    }
    assert {ref.file for ref in index.group_referencers("extra")} == {"images/app.yaml"}
    assert index.group_referencers("absent") == []


def test_certificate_references_from_all_kinds() -> None:
    index = collect_references(
        {"app": make_image()}, {"corp": make_provider()}, {"main": make_store()}
    )
    files = {ref.file for ref in index.certificate_referencers("corp-ca")}
    assert files == {"images/app.yaml", "providers/corp.yaml", "stores/main.yaml"}
    keys = {ref.key for ref in index.certificate_referencers("corp-ca")}
    assert keys == {"certificates", "ca"}


def test_provider_and_tool_references() -> None:
    index = collect_references({"app": make_image()}, {}, {})
    assert [ref.file for ref in index.provider_referencers("corp")] == ["images/app.yaml"]
    assert set(index.tools) == {"python", "dotnet"}
    assert all(ref.key == "tools" for ref in index.tools["python"])


def test_reference_keys_and_kinds() -> None:
    index = collect_references({"app": make_image()}, {}, {})
    ref = index.group_referencers("main")[0]
    assert ref.key == "network.groups"
    assert ref.kind == "image"
