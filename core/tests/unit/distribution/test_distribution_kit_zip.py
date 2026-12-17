"""Упаковка кита образа в zip в папке раздачи (T-3.5.3, FR-DST-06)."""

from __future__ import annotations

import zipfile
from collections.abc import Callable
from pathlib import Path

import pytest

from sbx_studio.distribution.passport import file_sha256, read_checksum
from sbx_studio.distribution.service import DistributionService
from sbx_studio.shared.problems import CodeError

from .fakes import add_image, make_engine, make_library

EXPECTED_FILES = [
    "agent/entry.md",
    "assets/certs/ca.pem",
    "assets/certs/sub/chain.pem",
    "checks.sh",
    "instructions.md",
    "kit.dockerfile",
    "kit.yaml",
    "render.json",
]


def make_zip_service(
    tmp_path: Path, *, kit_dir: Callable[[str], Path] | None = None
) -> DistributionService:
    engine = make_engine(tmp_path)
    library = make_library(tmp_path)
    return DistributionService(
        engine=engine,
        client=None,
        library=library,
        scrubber=engine.scrubber,
        kit_dir=kit_dir,
    )


def write_kit_files(kit: Path) -> None:
    files = {
        "kit.yaml": "name: demo\n",
        "kit.dockerfile": "FROM scratch\n",
        "checks.sh": "echo ok\n",
        "instructions.md": "# Demo\n",
        "render.json": "{}\n",
        "agent/entry.md": "agent\n",
        "assets/tool.bin": "excluded-asset",
        "assets/certs/ca.pem": "-----BEGIN CERTIFICATE-----\n",
        "assets/certs/sub/chain.pem": "chain\n",
    }
    for relative, content in files.items():
        target = kit / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content.encode("utf-8"))


def test_zip_kit_creates_archive_with_expected_contents_and_checksum(tmp_path: Path) -> None:
    service = make_zip_service(tmp_path)
    add_image(service.library, "demo", "1.2.3")
    kit = service.library.current().root / ".studio" / "images" / "demo" / "kit"
    write_kit_files(kit)

    view = service.zip_kit("demo")

    assert view.name == "demo-1.2.3-kit.zip"
    zip_path = service.dist_dir() / view.name
    assert view.path == str(zip_path)
    assert view.size == zip_path.stat().st_size
    digest = file_sha256(zip_path)
    assert view.sha256 == digest
    assert view.created_at.tzinfo is not None
    assert view.image == "demo"
    assert view.version == "1.2.3"
    assert view.files == EXPECTED_FILES

    with zipfile.ZipFile(zip_path) as archive:
        infos = archive.infolist()
        assert [info.filename for info in infos] == EXPECTED_FILES
        assert all(info.date_time == (1980, 1, 1, 0, 0, 0) for info in infos)
        assert all(info.compress_type == zipfile.ZIP_DEFLATED for info in infos)
        assert "assets/tool.bin" not in [info.filename for info in infos]
        assert archive.read("kit.yaml") == b"name: demo\n"
        assert archive.read("assets/certs/ca.pem") == b"-----BEGIN CERTIFICATE-----\n"
        assert archive.read("agent/entry.md") == b"agent\n"
        assert not any(info.filename.endswith(".txt") for info in infos)

    checksum = zip_path.with_name(view.name + ".sha256")
    assert checksum.read_text(encoding="utf-8") == f"{digest}  {view.name}\n"
    assert read_checksum(checksum) == digest


def test_zip_kit_uses_injected_kit_dir(tmp_path: Path) -> None:
    root = tmp_path / "kits"
    kit = root / "demo" / "kit"
    write_kit_files(kit)
    service = make_zip_service(tmp_path, kit_dir=lambda name: root / name / "kit")
    add_image(service.library, "demo", "2.0.0")

    view = service.zip_kit("demo")

    assert view.name == "demo-2.0.0-kit.zip"
    assert view.files == EXPECTED_FILES
    assert (service.dist_dir() / view.name).is_file()


def test_zip_kit_requires_rendered_image(tmp_path: Path) -> None:
    service = make_zip_service(tmp_path)
    add_image(service.library, "empty", "1.0.0")

    with pytest.raises(CodeError) as error:
        service.zip_kit("empty")

    assert error.value.body.code == "render.not_rendered"
    assert error.value.body.params == {"name": "empty"}
    assert error.value.body.hints == ["render.hint.render_first"]
    assert not service.dist_dir().exists() or list(service.dist_dir().iterdir()) == []


def test_zip_kit_unknown_image_is_not_found(tmp_path: Path) -> None:
    service = make_zip_service(tmp_path)

    with pytest.raises(CodeError) as error:
        service.zip_kit("ghost")

    assert error.value.body.code == "render.image_not_found"
    assert error.value.body.params == {"name": "ghost"}
