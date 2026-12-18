"""Переименование таров образа в раздаче: тар, сумма и паспорт (T-3.9.3)."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest

from sbx_studio.distribution.passport import (
    checksum_path_for,
    passport_path_for,
    read_checksum,
    read_passport,
    write_checksum,
    write_passport,
)
from sbx_studio.distribution.rename import rename_tars_for_image
from sbx_studio.pipeline.models import TarPassport
from sbx_studio.shared.scrubber import SecretScrubber


def _passport(tar_path: Path, *, image: str = "demo", version: str = "1.0.0") -> TarPassport:
    return TarPassport(
        schema=1,
        image=image,
        version=version,
        title="Demo",
        agent_kind="shell",
        agent_release=None,
        server_port=4096,
        network_allow=[],
        env=[],
        provider=None,
        certificates=[],
        sbx_version="v0.56.0",
        library_schema=1,
        created_at=datetime(2026, 12, 16, 10, 0, 0, tzinfo=UTC),
        size=3,
        sha256="a" * 64,
        template=f"docker.io/library/{image}:{version}",
        tar=tar_path.name,
    )


def test_rename_tars_for_image_moves_tar_checksum_and_passport(tmp_path: Path) -> None:
    folder = tmp_path / "dist"
    folder.mkdir()
    tar = folder / "demo-1.0.0.tar"
    tar.write_bytes(b"tar")
    digest = "b" * 64
    write_checksum(checksum_path_for(tar), digest, tar.name)
    write_passport(passport_path_for(tar), _passport(tar))
    unrelated = folder / "other-1.0.0.tar"
    unrelated.write_bytes(b"other")
    # Тар без паспорта — имя разбирается по шаблону.
    nameless = folder / "demo-2.0.0.tar"
    nameless.write_bytes(b"second")

    moved = rename_tars_for_image(folder, "demo", "renamed", scrubber=SecretScrubber())

    target = folder / "renamed-1.0.0.tar"
    assert moved == [(tar, target), (nameless, folder / "renamed-2.0.0.tar")]
    assert not tar.exists()
    assert target.read_bytes() == b"tar"
    assert not checksum_path_for(tar).exists()
    target_checksum = checksum_path_for(target)
    assert read_checksum(target_checksum) == digest
    assert target.name in target_checksum.read_text(encoding="utf-8")
    assert not passport_path_for(tar).exists()
    passport = read_passport(passport_path_for(target))
    assert passport is not None
    assert passport.image == "renamed"
    assert passport.tar == target.name
    assert nameless.exists() is False
    assert unrelated.exists()


def test_rename_tars_for_image_missing_or_empty_folder(tmp_path: Path) -> None:
    missing = tmp_path / "missing"
    assert rename_tars_for_image(missing, "demo", "renamed", scrubber=SecretScrubber()) == []

    empty = tmp_path / "empty"
    empty.mkdir()
    assert rename_tars_for_image(empty, "demo", "renamed", scrubber=SecretScrubber()) == []


def test_rename_tars_for_image_target_conflict_raises(tmp_path: Path) -> None:
    folder = tmp_path / "dist"
    folder.mkdir()
    tar = folder / "demo-1.0.0.tar"
    tar.write_bytes(b"tar")
    write_checksum(checksum_path_for(tar), "c" * 64, tar.name)
    existing = folder / "renamed-1.0.0.tar"
    existing.write_bytes(b"existing")

    with pytest.raises(FileExistsError):
        rename_tars_for_image(folder, "demo", "renamed", scrubber=SecretScrubber())

    assert tar.is_file()
    assert checksum_path_for(tar).is_file()
    assert existing.read_bytes() == b"existing"
    assert not checksum_path_for(existing).exists()
