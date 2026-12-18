"""Ссылки на образ из раздачи: шаблоны и песочницы (T-3.9.5, FR-IMG-17)."""

from __future__ import annotations

from pathlib import Path

from sbx_studio.distribution.service import DistributionService
from sbx_studio.sbx.models import SandboxInfo
from sbx_studio.shared.scrubber import SecretScrubber

from .fakes import (
    StubClient,
    make_engine,
    make_library,
    sandbox_summary,
    template,
)


def make_service(tmp_path: Path, client: StubClient | None) -> DistributionService:
    return DistributionService(
        engine=make_engine(tmp_path),
        client=client.as_api() if client is not None else None,
        library=make_library(tmp_path),
        scrubber=SecretScrubber(),
    )


def test_templates_and_sandboxes_using_image(tmp_path: Path) -> None:
    client = StubClient()
    client.templates = [
        template("docker.io/library/opencode", "0.1.0", "sha256:aaa"),
        template("docker.io/library/other", "0.1.0", "sha256:bbb"),
    ]
    client.sandboxes = [sandbox_summary("sbx-one"), sandbox_summary("sbx-two")]
    client.infos = {
        "sbx-one": SandboxInfo(name="sbx-one", image_digest="sha256:aaa"),
        "sbx-two": SandboxInfo(name="sbx-two", image_digest="sha256:other"),
    }
    service = make_service(tmp_path, client)

    assert service.templates_using_image("opencode", "0.1.0") == [
        "docker.io/library/opencode:0.1.0"
    ]
    assert service.sandboxes_using_image("opencode", "0.1.0") == ["sbx-one"]
    assert service.templates_using_image("opencode", "9.9.9") == []
    assert service.sandboxes_using_image("opencode", "9.9.9") == []


def test_no_client_gives_empty_lists(tmp_path: Path) -> None:
    service = make_service(tmp_path, None)
    assert service.templates_using_image("opencode", "0.1.0") == []
    assert service.sandboxes_using_image("opencode", "0.1.0") == []
    assert service.references_for_images([("opencode", "0.1.0")]) == {
        ("opencode", "0.1.0"): ([], [])
    }


def test_references_for_images_uses_one_cli_pass(tmp_path: Path) -> None:
    client = StubClient()
    client.templates = [
        template("docker.io/library/opencode", "0.1.0", "sha256:aaa"),
        template("docker.io/library/other", "0.1.0", "sha256:bbb"),
        template("docker.io/library/opencode", "0.2.0", "sha256:ccc"),
    ]
    client.sandboxes = [sandbox_summary("sbx-one"), sandbox_summary("sbx-two")]
    client.infos = {
        "sbx-one": SandboxInfo(name="sbx-one", image_digest="sha256:aaa"),
        "sbx-two": SandboxInfo(name="sbx-two", image_digest="sha256:bbb"),
    }
    service = make_service(tmp_path, client)
    pairs = [
        ("opencode", "0.1.0"),
        ("opencode", "0.2.0"),
        ("other", "0.1.0"),
        ("missing", "1.0.0"),
    ]

    batch = service.references_for_images(pairs)

    assert client.list_templates_calls == 1
    assert client.list_sandboxes_calls == 1
    assert client.inspect_calls == ["sbx-one", "sbx-two"]
    assert batch == {
        pair: (service.templates_using_image(*pair), service.sandboxes_using_image(*pair))
        for pair in pairs
    }
    assert batch[("opencode", "0.1.0")] == (
        ["docker.io/library/opencode:0.1.0"],
        ["sbx-one"],
    )
    assert batch[("opencode", "0.2.0")] == (["docker.io/library/opencode:0.2.0"], [])
    assert batch[("missing", "1.0.0")] == ([], [])


def test_references_for_images_skips_sandbox_infos_without_matches(tmp_path: Path) -> None:
    client = StubClient()
    client.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    client.sandboxes = [sandbox_summary("sbx-one")]
    client.infos = {"sbx-one": SandboxInfo(name="sbx-one", image_digest="sha256:aaa")}
    service = make_service(tmp_path, client)

    batch = service.references_for_images([("ghost", "1.0.0")])

    assert batch == {("ghost", "1.0.0"): ([], [])}
    assert client.list_templates_calls == 1
    assert client.list_sandboxes_calls == 0
    assert client.inspect_calls == []
