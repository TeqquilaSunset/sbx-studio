"""Списки шаблонов и таров раздачи: фильтр, соответствие, паспорт и сумма (FR-DST-07)."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest

from sbx_studio.distribution.passport import (
    checksum_path_for,
    file_sha256,
    passport_path_for,
    write_checksum,
    write_passport,
)
from sbx_studio.distribution.service import DistributionService
from sbx_studio.pipeline.models import TarPassport
from sbx_studio.sbx.models import SandboxInfo
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber

from .fakes import (
    StubClient,
    add_image,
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


def test_templates_filter_service_and_match_images_and_sandboxes(tmp_path: Path) -> None:
    client = StubClient()
    client.templates = [
        template("docker.io/library/sbx-kit-src", "kit-abcdef", "sha256:kit"),
        template("docker.io/library/sandbox-kit-assembled", "hash", "sha256:assembled"),
        template(
            "docker.io/library/opencode",
            "0.1.0",
            "sha256:aaa",
            size=123,
            flavor="opencode",
            created_at="2026-12-16T10:00:00Z",
        ),
        template("bare", "1.0.0", "sha256:bbb", size=None, flavor=None, created_at=""),
    ]
    client.sandboxes = [sandbox_summary("sbx-a"), sandbox_summary("sbx-b")]
    client.infos = {
        "sbx-a": SandboxInfo(
            name="sbx-a",
            image="sandbox-kit-assembled:other",
            image_digest="sha256:aaa",
        ),
        "sbx-b": SandboxInfo(
            name="sbx-b",
            image="custom/opencode:0.1.0",
            image_digest="sha256:zzz",
        ),
    }
    service = make_service(tmp_path, client)

    views = service.templates()

    assert [view.reference for view in views] == [
        "docker.io/library/opencode:0.1.0",
        "docker.io/library/bare:1.0.0",
    ]
    opencode = views[0]
    assert opencode.repository == "docker.io/library/opencode"
    assert opencode.tag == "0.1.0"
    assert opencode.digest == "sha256:aaa"
    assert opencode.size == 123
    assert opencode.flavor == "opencode"
    assert opencode.created_at == "2026-12-16T10:00:00Z"
    assert opencode.images == ["opencode"]
    assert opencode.sandboxes == ["sbx-a", "sbx-b"]

    bare = views[1]
    assert bare.reference == "docker.io/library/bare:1.0.0"
    assert bare.images == []
    assert bare.sandboxes == []
    assert bare.created_at is None


def test_templates_without_client_fail_with_no_sbx(tmp_path: Path) -> None:
    service = make_service(tmp_path, None)

    with pytest.raises(CodeError) as error:
        service.templates()

    assert error.value.body.code == "system.no_sbx"


def write_valid_passport(
    tar_path: Path,
    *,
    image: str = "opencode",
    version: str = "0.1.0",
    digest: str,
    size: int,
) -> TarPassport:
    return TarPassport(
        schema=1,
        image=image,
        version=version,
        title="OpenCode",
        agent_kind="opencode",
        agent_release=None,
        server_port=4096,
        network_allow=["opencode.ai:443"],
        env=[],
        provider=None,
        certificates=[],
        sbx_version="v0.56.0",
        library_schema=1,
        created_at=datetime(2026, 12, 16, 10, 0, 0, tzinfo=UTC),
        size=size,
        sha256=digest,
        template=f"docker.io/library/{image}:{version}",
        tar=tar_path.name,
    )


def test_tars_with_passport_checksum_and_without_sidecars(tmp_path: Path) -> None:
    client = StubClient()
    client.templates = [template("docker.io/library/opencode", "0.1.0", "sha256:aaa")]
    service = make_service(tmp_path, client)
    dist = service.dist_dir()
    dist.mkdir(parents=True, exist_ok=True)

    full = dist / "opencode-0.1.0.tar"
    full.write_bytes(b"one")
    digest = file_sha256(full)
    write_checksum(checksum_path_for(full), digest, full.name)
    write_passport(passport_path_for(full), write_valid_passport(full, digest=digest, size=3))

    bare = dist / "other-1.0.0.tar"
    bare.write_bytes(b"two")

    broken = dist / "broken-1.0.0.tar"
    broken.write_bytes(b"three")
    (dist / "broken-1.0.0.txt").write_text("{not json", encoding="utf-8")

    views = {view.name: view for view in service.tars()}

    assert sorted(views) == ["broken-1.0.0.tar", "opencode-0.1.0.tar", "other-1.0.0.tar"]
    with_sidecars = views["opencode-0.1.0.tar"]
    assert with_sidecars.size == 3
    assert with_sidecars.created_at.tzinfo is not None
    assert with_sidecars.sha256 == digest
    assert with_sidecars.passport is not None
    assert with_sidecars.passport.image == "opencode"
    assert with_sidecars.passport.version == "0.1.0"
    assert with_sidecars.passport.size == 3
    assert with_sidecars.passport.sha256 == digest
    assert with_sidecars.template == "docker.io/library/opencode:0.1.0"
    assert with_sidecars.image == "opencode"

    without = views["other-1.0.0.tar"]
    assert without.size == 3
    assert without.sha256 is None
    assert without.passport is None
    assert without.template is None
    assert without.image is None

    unreadable = views["broken-1.0.0.tar"]
    assert unreadable.passport is None
    assert unreadable.template is None
    assert unreadable.image is None


def test_tars_work_without_client_and_template_is_none(tmp_path: Path) -> None:
    service = make_service(tmp_path, None)
    dist = service.dist_dir()
    dist.mkdir(parents=True, exist_ok=True)
    tar = dist / "opencode-0.1.0.tar"
    tar.write_bytes(b"payload")

    views = service.tars()

    assert len(views) == 1
    assert views[0].name == "opencode-0.1.0.tar"
    assert views[0].sha256 is None
    assert views[0].template is None
    assert views[0].image == "opencode"


def test_tars_match_image_from_library_and_empty_without_directory(tmp_path: Path) -> None:
    service = make_service(tmp_path, StubClient())
    add_image(service.library, "demo", "1.0.0")
    assert service.tars() == []
    dist = service.dist_dir()
    dist.mkdir(parents=True, exist_ok=True)
    tar = dist / "demo-1.0.0.tar"
    tar.write_bytes(b"demo")

    views = service.tars()

    assert [view.name for view in views] == ["demo-1.0.0.tar"]
    assert views[0].image == "demo"
    assert views[0].template is None
