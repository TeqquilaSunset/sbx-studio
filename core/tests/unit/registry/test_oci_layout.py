"""Разбор и сборка OCI-layout тара шаблона (T-3.1.3, 11.2 факт 5)."""

from __future__ import annotations

import json
import tarfile
from pathlib import Path

import pytest

from sbx_studio.registry.oci_layout import (
    OCI_MANIFEST_MEDIA_TYPE,
    OciLayout,
    OciLayoutError,
    build_oci_layout_tar,
    digest_bytes,
)
from sbx_studio.registry.oci_passport import ReleasePassport, passport_to_labels

from .helpers import build_image_tar, make_image, write_raw_layout_tar


def read_member(archive: tarfile.TarFile, name: str) -> bytes:
    handle = archive.extractfile(name)
    assert handle is not None
    return handle.read()


def passport_labels() -> dict[str, str]:
    return passport_to_labels(
        ReleasePassport(
            schema=1,
            image="demo",
            version="1.0.0",
            title="Demo",
            agent_kind="shell",
            network_allow=["example.test"],
            env=["PATH"],
            sbx_version="0.56.0",
            library_schema=1,
            created_at="2026-12-18T10:00:00Z",
            size=12345,
        )
    )


def test_reads_layout_tar_and_config_metadata(tmp_path: Path) -> None:
    image = make_image(labels=passport_labels(), layers=[b"first-layer\n", b"second-layer"])
    tar_path = build_image_tar(tmp_path / "demo-1.0.0.tar", image)

    with OciLayout(tar_path) as layout:
        assert layout.manifest_digest == image.manifest_digest
        assert layout.manifest_size == len(image.manifest_bytes)
        assert layout.manifest_media_type == OCI_MANIFEST_MEDIA_TYPE
        assert layout.manifest_data["config"]["digest"] == image.config_digest
        assert layout.config.digest == image.config_digest
        assert layout.config.size == len(image.config_bytes)
        assert [layer.digest for layer in layout.layers] == image.layer_digests
        assert [item.digest for item in layout.blobs] == [
            image.config_digest,
            *image.layer_digests,
        ]
        assert layout.legacy_tags == ("demo:1.0.0",)
        assert layout.config_bytes == image.config_bytes
        assert layout.config_data["config"]["Labels"]["io.sbx-studio.image"] == "demo"
        assert layout.read_blob(image.layer_digests[0]) == image.layers[0]
        assert b"".join(layout.iter_blob(image.layer_digests[1], chunk_size=3)) == image.layers[1]
        assert layout.blob_size(image.config_digest) == len(image.config_bytes)
        layout.verify_blob(image.config_digest)
        layout.verify_blob(image.layer_digests[0])
        handle = layout.open_blob(image.config_digest)
        try:
            assert handle.read() == image.config_bytes
        finally:
            handle.close()
    assert layout.closed


def test_build_layout_tar_contract_and_streamed_blobs(tmp_path: Path) -> None:
    image = make_image(layers=[b"a" * 1000, b"b" * 1500], labels=passport_labels())
    dest = tmp_path / "built.tar"

    def chunks(data: bytes, size: int = 7) -> list[bytes]:
        return [data[index : index + size] for index in range(0, len(data), size)]

    built = build_oci_layout_tar(
        dest,
        manifest_bytes=image.manifest_bytes,
        image="demo",
        version="1.0.0",
        blobs={
            image.config_digest: iter(chunks(image.config_bytes)),
            image.layer_digests[0]: chunks(image.layers[0]),
            image.layer_digests[1]: chunks(image.layers[1]),
        },
    )
    assert built.tar_path == dest
    assert built.manifest_digest == image.manifest_digest
    assert built.content_size == (
        len(image.manifest_bytes) + len(image.config_bytes) + sum(map(len, image.layers))
    )
    assert built.tar_size == dest.stat().st_size
    assert list(tmp_path.glob("*.part")) == []

    with tarfile.open(dest, "r:") as archive:
        names = archive.getnames()
        assert "oci-layout" in names
        assert "index.json" in names
        assert "manifest.json" in names
        assert "blobs" in names
        assert "blobs/sha256" in names
        layout_doc = json.loads(read_member(archive, "oci-layout"))
        assert layout_doc == {"imageLayoutVersion": "1.0.0"}
        index = json.loads(read_member(archive, "index.json"))
        descriptor = index["manifests"][0]
        assert descriptor["mediaType"] == OCI_MANIFEST_MEDIA_TYPE
        assert descriptor["digest"] == image.manifest_digest
        assert descriptor["size"] == len(image.manifest_bytes)
        assert descriptor["annotations"]["org.opencontainers.image.ref.name"] == "1.0.0"
        legacy = json.loads(read_member(archive, "manifest.json"))
        assert legacy[0]["RepoTags"] == ["demo:1.0.0"]
        assert legacy[0]["Config"].startswith("blobs/sha256/")
        assert len(legacy[0]["Layers"]) == 2
        layer_blob = read_member(
            archive,
            "blobs/sha256/" + image.layer_digests[0].split(":", 1)[1],
        )
        assert layer_blob == image.layers[0]

    with OciLayout(dest) as layout:
        assert layout.manifest_digest == image.manifest_digest
        assert layout.config_data["config"]["Labels"]["io.sbx-studio.image"] == "demo"


def test_build_rejects_digest_mismatch_and_removes_partial(tmp_path: Path) -> None:
    image = make_image(layers=[b"good-layer"])
    dest = tmp_path / "bad.tar"
    with pytest.raises(OciLayoutError) as error:
        build_oci_layout_tar(
            dest,
            manifest_bytes=image.manifest_bytes,
            image="demo",
            version="1.0.0",
            blobs={
                image.config_digest: image.config_bytes,
                image.layer_digests[0]: b"corrupted-layer",
            },
        )
    assert error.value.code == "store.digest_mismatch"
    assert not dest.exists()
    assert list(tmp_path.glob("*.part")) == []
    assert str(dest) not in str(error.value)


def test_legacy_manifest_fallback_without_index(tmp_path: Path) -> None:
    image = make_image(labels=passport_labels())
    path = tmp_path / "legacy.tar"
    write_raw_layout_tar(
        path,
        manifest_bytes=image.manifest_bytes,
        config_bytes=image.config_bytes,
        layers={image.layer_digests[0]: image.layers[0]},
    )
    with tarfile.open(path, "r:") as archive:
        names = archive.getnames()
        assert "index.json" in names
    # Убираем index.json, оставляя oci-layout, manifest.json и блобы.
    legacy_only = tmp_path / "legacy-only.tar"
    with tarfile.open(path, "r:") as source, tarfile.open(legacy_only, "w") as target:
        for member in source.getmembers():
            if member.name == "index.json":
                continue
            handle = source.extractfile(member)
            if handle is not None:
                target.addfile(member, handle)
    with OciLayout(legacy_only) as layout:
        assert layout.manifest_digest == image.manifest_digest
        assert layout.legacy_tags == ("demo:1.0.0",)
        assert layout.config.digest == image.config_digest


def test_nested_index_resolves_image_manifest(tmp_path: Path) -> None:
    image = make_image(labels=passport_labels())
    nested_path = tmp_path / "nested.tar"
    inner_index = {
        "schemaVersion": 2,
        "mediaType": "application/vnd.oci.image.index.v1+json",
        "manifests": [
            {
                "mediaType": OCI_MANIFEST_MEDIA_TYPE,
                "digest": image.manifest_digest,
                "size": len(image.manifest_bytes),
            }
        ],
    }
    inner_bytes = json.dumps(inner_index).encode("utf-8")
    inner_digest = digest_bytes(inner_bytes)
    entries: dict[str, bytes] = {
        "oci-layout": b'{"imageLayoutVersion":"1.0.0"}',
        "index.json": json.dumps(
            {
                "schemaVersion": 2,
                "mediaType": "application/vnd.oci.image.index.v1+json",
                "manifests": [
                    {
                        "mediaType": "application/vnd.oci.image.index.v1+json",
                        "digest": inner_digest,
                        "size": len(inner_bytes),
                    }
                ],
            }
        ).encode("utf-8"),
        "blobs/sha256/" + inner_digest.split(":", 1)[1]: inner_bytes,
        "blobs/sha256/" + image.manifest_digest.split(":", 1)[1]: image.manifest_bytes,
        "blobs/sha256/" + image.config_digest.split(":", 1)[1]: image.config_bytes,
        "blobs/sha256/" + image.layer_digests[0].split(":", 1)[1]: image.layers[0],
    }
    with tarfile.open(nested_path, "w") as archive:
        for name, data in entries.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, __import__("io").BytesIO(data))
    with OciLayout(nested_path) as layout:
        assert layout.manifest_digest == image.manifest_digest
        assert layout.config.digest == image.config_digest


def test_invalid_layouts_raise_without_local_path(tmp_path: Path) -> None:
    missing = tmp_path / "USERNAME" / "missing.tar"
    missing.parent.mkdir()
    with pytest.raises(OciLayoutError) as error:
        OciLayout(missing)
    assert error.value.code == "store.invalid_layout"
    assert "USERNAME" not in str(error.value)
    assert str(tmp_path) not in str(error.value)

    image = make_image()
    no_manifest = tmp_path / "no-manifest.tar"
    with tarfile.open(no_manifest, "w") as archive:
        info = tarfile.TarInfo("oci-layout")
        data = b'{"imageLayoutVersion":"1.0.0"}'
        info.size = len(data)
        archive.addfile(info, __import__("io").BytesIO(data))
    with pytest.raises(OciLayoutError) as no_manifest_error:
        OciLayout(no_manifest)
    assert no_manifest_error.value.code == "store.invalid_layout"

    # Манифест ссылается на блоб, которого нет в таре.
    broken = tmp_path / "broken.tar"
    with tarfile.open(broken, "w") as archive:
        layout_doc = b'{"imageLayoutVersion":"1.0.0"}'
        index = json.dumps(
            {
                "schemaVersion": 2,
                "manifests": [
                    {
                        "mediaType": OCI_MANIFEST_MEDIA_TYPE,
                        "digest": image.manifest_digest,
                        "size": len(image.manifest_bytes),
                    }
                ],
            }
        ).encode()
        for name, data in (
            ("oci-layout", layout_doc),
            ("index.json", index),
            (
                "blobs/sha256/" + image.manifest_digest.split(":", 1)[1],
                image.manifest_bytes,
            ),
        ):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            archive.addfile(info, __import__("io").BytesIO(data))
    with pytest.raises(OciLayoutError) as broken_error:
        OciLayout(broken)
    assert broken_error.value.code == "store.invalid_layout"
    assert image.config_digest in str(broken_error.value)


def test_open_rejects_non_tar_and_closed_operations(tmp_path: Path) -> None:
    garbage = tmp_path / "garbage.tar"
    garbage.write_bytes(b"not a tar archive")
    with pytest.raises(OciLayoutError) as error:
        OciLayout(garbage)
    assert error.value.code == "store.invalid_layout"

    image = make_image()
    tar_path = build_image_tar(tmp_path / "ok.tar", image)
    layout = OciLayout(tar_path)
    layout.close()
    layout.close()
    with pytest.raises(OciLayoutError):
        layout.read_blob(image.config_digest)
