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
