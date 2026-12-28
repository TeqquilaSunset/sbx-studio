"""Копирование выпуска в папку (T-3.5.1, FR-DST-04): операция dist.copy."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from pathlib import Path

import pytest

from sbx_studio.distribution import operations as operations_module
from sbx_studio.distribution.passport import (
    checksum_path_for,
    file_sha256,
    passport_path_for,
    read_checksum,
    write_checksum,
    write_passport,
)
from sbx_studio.distribution.service import DistributionService
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.pipeline.models import TarPassport
from sbx_studio.shared.problems import CodeError

from .fakes import make_engine, make_library


def make_copy_service(tmp_path: Path) -> DistributionService:
    """Служба без клиента sbx: копирование его не требует."""
    engine = make_engine(tmp_path)
    return DistributionService(
        engine=engine,
        client=None,
        library=make_library(tmp_path),
        scrubber=engine.scrubber,
    )


def write_release(
    service: DistributionService,
    *,
    name: str = "demo-1.0.0.tar",
    payload: bytes = b"tar-data",
    sidecars: bool = True,
) -> tuple[Path, Path | None, Path | None]:
    """Тар в каталоге раздачи с файлом суммы и паспортом (или без них)."""
    dist = service.dist_dir()
    dist.mkdir(parents=True, exist_ok=True)
    tar = dist / name
    tar.write_bytes(payload)
    if not sidecars:
        return tar, None, None
    digest = file_sha256(tar)
    checksum = checksum_path_for(tar)
    write_checksum(checksum, digest, tar.name)
    passport_path = passport_path_for(tar)
    passport = TarPassport(
        schema=1,
        image="demo",
        version="1.0.0",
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
        size=len(payload),
        sha256=digest,
        template="docker.io/library/demo:1.0.0",
        tar=tar.name,
    )
    write_passport(passport_path, passport)
    return tar, checksum, passport_path


async def test_copy_copies_tar_checksum_and_passport_with_progress(tmp_path: Path) -> None:
    service = make_copy_service(tmp_path)
    payload = b"x" * (2 * 1024 * 1024 + 123)
    tar, checksum, passport = write_release(service, payload=payload)
    assert checksum is not None and passport is not None
    destination = tmp_path / "out"
    destination.mkdir()

    operation = service.submit_copy(tar.name, str(destination))

    assert operation.type == "dist.copy"
    assert operation.object == tar.name
    assert operation.queue_class is None
    assert operation.title.code == "op.dist.copy"
    assert operation.title.params == {"name": tar.name}
    final = await service.engine.wait_terminal(operation.id, timeout=10.0)

    assert final.status is OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == ["check", "copy", "verify"]
    assert all(step.status is StepStatus.SUCCEEDED for step in final.steps)
    assert [step.title.code for step in final.steps] == [
        "step.distribution.check",
        "step.distribution.copy",
        "step.distribution.verify",
    ]
    for source in (tar, checksum, passport):
        copied = destination / source.name
        assert copied.is_file()
        assert copied.read_bytes() == source.read_bytes()
    assert read_checksum(destination / checksum.name) == file_sha256(destination / tar.name)
    total = sum(path.stat().st_size for path in (tar, checksum, passport))
    assert final.progress is not None
    assert final.progress.unit == "bytes"
    assert final.progress.done == total
    assert final.progress.total == total
    assert final.progress.rate is not None and final.progress.rate >= 0
    log = service.engine.logs.read_text(operation.id)
    for source in (tar, checksum, passport):
        assert f"copied {source.name} (" in log
    assert f"copied 3 file(s), {total} bytes in " in log
    assert "verified" in log


async def test_copy_without_checksum_file_computes_source_digest(tmp_path: Path) -> None:
    service = make_copy_service(tmp_path)
    tar, _checksum, _passport = write_release(service, sidecars=False)
    destination = tmp_path / "out"
    destination.mkdir()

    operation = service.submit_copy(tar.name, str(destination))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert sorted(path.name for path in destination.iterdir()) == [tar.name]
    assert (destination / tar.name).read_bytes() == tar.read_bytes()
    assert final.progress is not None
    assert final.progress.total == tar.stat().st_size


async def test_copy_cancel_removes_temporary_files(tmp_path: Path) -> None:
    service = make_copy_service(tmp_path)
    tar, _checksum, _passport = write_release(service, payload=b"c" * (4 * 1024 * 1024))
    destination = tmp_path / "out"
    destination.mkdir()

    operation = service.submit_copy(tar.name, str(destination))
    for _ in range(100_000):
        if operation.progress is not None and (operation.progress.done or 0) > 0:
            break
        await asyncio.sleep(0)
    else:
        raise AssertionError("copy progress was not reported")
    service.engine.cancel(operation.id)
    final = await service.engine.wait_terminal(operation.id, timeout=5.0)

    assert final.status is OperationStatus.INTERRUPTED
    assert final.error is not None
    assert final.error.code == "op.cancelled"
    assert list(destination.iterdir()) == []


async def test_copy_checksum_mismatch_removes_copied_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_copy_service(tmp_path)
    tar, checksum, passport = write_release(service)
    assert checksum is not None and passport is not None
    destination = tmp_path / "out"
    destination.mkdir()
    expected = file_sha256(tar)
    actual = "0" * 64
    real_hash = file_sha256

    def altered_hash(path: Path) -> str:
        if path == destination / tar.name:
            return actual
        return real_hash(path)

    monkeypatch.setattr(operations_module, "file_sha256", altered_hash)

    operation = service.submit_copy(tar.name, str(destination))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "tar.checksum_mismatch"
    assert final.error.params == {
        "path": str(destination / tar.name),
        "expected": expected,
        "actual": actual,
    }
    verify_step = next(step for step in final.steps if step.id == "verify")
    assert verify_step.status is StepStatus.FAILED
    assert list(destination.iterdir()) == []
    log = service.engine.logs.read_text(operation.id)
    assert f"checksum mismatch for {tar.name}" in log


def test_copy_destination_invalid_reasons(tmp_path: Path) -> None:
    service = make_copy_service(tmp_path)
    tar, _checksum, _passport = write_release(service)

    with pytest.raises(CodeError) as error:
        service.submit_copy(tar.name, "relative/out")
    assert error.value.body.code == "tar.destination_invalid"
    assert error.value.body.params["reason"] == "not_absolute"

    missing = tmp_path / "missing"
    with pytest.raises(CodeError) as error:
        service.submit_copy(tar.name, str(missing))
    assert error.value.body.code == "tar.destination_invalid"
    assert error.value.body.params["reason"] == "not_found"

    not_dir = tmp_path / "file.txt"
    not_dir.write_text("x", encoding="utf-8")
    with pytest.raises(CodeError) as error:
        service.submit_copy(tar.name, str(not_dir))
    assert error.value.body.code == "tar.destination_invalid"
    assert error.value.body.params["reason"] == "not_dir"

    dist = service.dist_dir()
    with pytest.raises(CodeError) as error:
        service.submit_copy(tar.name, str(dist))
    assert error.value.body.code == "tar.destination_invalid"
    assert error.value.body.params["reason"] == "same_folder"

    inner = dist / "nested"
    inner.mkdir()
    with pytest.raises(CodeError) as error:
        service.submit_copy(tar.name, str(inner))
    assert error.value.body.code == "tar.destination_invalid"
    assert error.value.body.params["reason"] == "same_folder"


def test_copy_tar_must_be_file_in_dist(tmp_path: Path) -> None:
    service = make_copy_service(tmp_path)
    destination = tmp_path / "out"
    destination.mkdir()

    for name in ("missing.tar", "../demo-1.0.0.tar", "demo-1.0.0.zip", ""):
        with pytest.raises(CodeError) as error:
            service.submit_copy(name, str(destination))
        assert error.value.body.code == "tar.not_found"
        assert error.value.body.params == {"path": name}


async def test_copy_destination_exists_with_other_checksum(tmp_path: Path) -> None:
    service = make_copy_service(tmp_path)
    tar, checksum, passport = write_release(service)
    assert checksum is not None and passport is not None
    destination = tmp_path / "out"
    destination.mkdir()
    existing = destination / tar.name
    existing.write_bytes(b"other-release")

    # Конфликт сумм проверяется в операции (шаг check), а не при подаче.
    operation = service.submit_copy(tar.name, str(destination))
    final = await service.engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "tar.destination_exists"
    assert final.error.params == {"path": str(existing)}
    check_step = next(step for step in final.steps if step.id == "check")
    assert check_step.status is StepStatus.FAILED
    # Файл назначения не перезаписан, побочные файлы не скопированы.
    assert existing.read_bytes() == b"other-release"
    assert sorted(path.name for path in destination.iterdir()) == [tar.name]

    existing.write_bytes(tar.read_bytes())
    operation = service.submit_copy(tar.name, str(destination))
    final = await service.engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert existing.read_bytes() == tar.read_bytes()


async def test_copy_verifies_actual_tar_not_stale_checksum(tmp_path: Path) -> None:
    service = make_copy_service(tmp_path)
    tar, checksum, passport = write_release(service)
    assert checksum is not None and passport is not None
    stale = "0" * 64
    write_checksum(checksum, stale, tar.name)
    destination = tmp_path / "out"
    destination.mkdir()

    operation = service.submit_copy(tar.name, str(destination))
    final = await service.engine.wait_terminal(operation.id)

    assert final.status is OperationStatus.SUCCEEDED
    assert (destination / tar.name).read_bytes() == tar.read_bytes()
    assert read_checksum(destination / checksum.name) == stale


async def test_copy_synced_folder_requires_confirmation(tmp_path: Path) -> None:
    service = make_copy_service(tmp_path)
    tar, _checksum, _passport = write_release(service)
    destination = tmp_path / "OneDrive" / "release"
    destination.mkdir(parents=True)

    with pytest.raises(CodeError) as error:
        service.submit_copy(tar.name, str(destination))
    assert error.value.body.code == "tar.destination_synced"
    assert error.value.body.params == {"path": str(destination), "kind": "onedrive"}
    assert error.value.body.hints == ["tar.hint.synced_folder"]

    operation = service.submit_copy(tar.name, str(destination), confirmed=True)
    final = await service.engine.wait_terminal(operation.id)
    assert final.status is OperationStatus.SUCCEEDED
    assert (destination / tar.name).read_bytes() == tar.read_bytes()
