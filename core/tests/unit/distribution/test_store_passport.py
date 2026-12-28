"""Паспорт выпуска до импорта и «использовать без загрузки» на подделках (T-3.13.89)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from sbx_studio.registry.launches import LaunchRecordStore
from sbx_studio.registry.oci import ReleaseInfo
from sbx_studio.registry.oci_passport import ReleasePassport
from sbx_studio.registry.passport import StorePassportService
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber

from .fakes import make_library


def _store_document() -> dict[str, Any]:
    return {
        "schema": 1,
        "title": "Corp registry",
        "kind": "oci",
        "endpoint": "registry.example.test",
        "namespace": "sbx",
        "auth": {"method": "anonymous"},
    }


def _passport() -> ReleasePassport:
    return ReleasePassport(
        schema=1,
        image="demo",
        version="1.0.0",
        title="Demo release",
        agent_kind="opencode",
        agent_release="1.2.3",
        server_port=8080,
        network_allow=["*.example.test:443"],
        env=["DEMO_TOKEN"],
        provider=None,
        certificates=[],
        sbx_version="v0.56.0",
        library_schema=1,
        created_at="2026-12-18T10:00:00.000Z",
        size=1200,
        sha256="b" * 64,
    )


class FakeOciStore:
    """Подделка OCI-клиента с каталогом выпусков; слои не запрашиваются."""

    def __init__(self) -> None:
        self.closed = False
        self.list_calls = 0
        self.release = ReleaseInfo(
            image="demo",
            version="1.0.0",
            title="Demo release",
            tag="1.0.0",
            digest="sha256:" + "a" * 64,
            repository="sbx/demo",
            size=1200,
            passport=_passport(),
        )

    async def list_releases(self) -> list[ReleaseInfo]:
        self.list_calls += 1
        return [self.release.model_copy(deep=True)]

    async def aclose(self) -> None:
        self.closed = True


def _make_service(
    tmp_path: Path, client: FakeOciStore
) -> tuple[StorePassportService, LaunchRecordStore, Any]:
    library = make_library(tmp_path)
    library.current().write_document("store", "corp", _store_document(), None)
    launches = LaunchRecordStore(tmp_path / "data")
    service = StorePassportService(
        library,
        scrubber=SecretScrubber(),
        client_factory=lambda _store, _password, _ca: client,
        launches=launches,
    )
    return service, launches, library


async def test_read_passport_falls_back_to_catalog_releases(tmp_path: Path) -> None:
    client = FakeOciStore()
    service, _launches, _library = _make_service(tmp_path, client)

    view = await service.read_passport("corp", "demo", "1.0.0")

    assert view.store == "corp"
    assert view.store_title == "Corp registry"
    assert view.reference == "registry.example.test/sbx/demo:1.0.0"
    assert view.digest == "sha256:" + "a" * 64
    assert view.passport.image == "demo"
    assert view.passport.server_port == 8080
    assert client.list_calls == 1
    assert client.closed is True


async def test_use_release_creates_image_and_launch_record(tmp_path: Path) -> None:
    client = FakeOciStore()
    service, launches, library = _make_service(tmp_path, client)

    result = await service.use_release("corp", "demo", "1.0.0")

    assert result.image == "demo"
    assert result.version == "1.0.0"
    assert result.reference == "registry.example.test/sbx/demo:1.0.0"
    assert result.digest == "sha256:" + "a" * 64
    assert result.created is True
    assert result.updated is False
    image = library.current().read_document("image", "demo").model
    assert image.title == "Demo release"
    assert image.version == "1.0.0"
    assert image.agent.kind == "opencode"
    assert image.agent.release == "1.2.3"
    assert image.server.port == 8080
    assert image.network.allow == ["*.example.test:443"]
    records = launches.list_records(image="demo", version="1.0.0", library_id=library.current().id)
    assert len(records) == 1
    assert records[0].store == "corp"
    assert records[0].reference == "registry.example.test/sbx/demo:1.0.0"
    assert records[0].digest == "sha256:" + "a" * 64

    with pytest.raises(CodeError) as error:
        await service.use_release("corp", "demo", "1.0.0")
    assert error.value.body.code == "image.already_exists"
    assert error.value.body.params == {"name": "demo"}

    replaced = await service.use_release("corp", "demo", "1.0.0", replace=True)
    assert replaced.created is False
    assert replaced.updated is True


async def test_use_release_warns_when_launch_record_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = FakeOciStore()
    service, launches, library = _make_service(tmp_path, client)

    def failing_record(record: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(launches, "record", failing_record)

    result = await service.use_release("corp", "demo", "1.0.0")

    assert result.created is True
    assert [issue.code for issue in result.warnings] == ["registry.launch_record_failed"]
    assert result.warnings[0].params == {
        "image": "demo",
        "version": "1.0.0",
        "store": "corp",
    }
    assert library.current().read_document("image", "demo").model.title == "Demo release"
