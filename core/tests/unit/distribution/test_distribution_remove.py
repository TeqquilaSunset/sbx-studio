"""Удаление таров раздачи (T-3.12.14, FR-DST-09): файлы, ошибки по каждому имени."""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.distribution.passport import checksum_path_for, passport_path_for
from sbx_studio.distribution.service import DistributionService
from sbx_studio.shared.scrubber import SecretScrubber

from .fakes import make_engine, make_library


def make_service(tmp_path: Path) -> DistributionService:
    return DistributionService(
        engine=make_engine(tmp_path),
        client=None,
        library=make_library(tmp_path),
        scrubber=SecretScrubber(),
    )


def write_tar(
    service: DistributionService, name: str = "demo-1.0.0.tar"
) -> tuple[Path, Path, Path]:
    """Тар с файлом суммы и паспортом в каталоге раздачи."""
    dist = service.dist_dir()
    dist.mkdir(parents=True, exist_ok=True)
    tar = dist / name
    tar.write_bytes(b"tar-data")
    checksum = checksum_path_for(tar)
    checksum.write_text("0" * 64 + f"  {name}\n", encoding="utf-8")
    passport = passport_path_for(tar)
    passport.write_text("{}", encoding="utf-8")
    return tar, checksum, passport


def test_remove_tars_removes_tar_checksum_and_passport(tmp_path: Path) -> None:
    service = make_service(tmp_path)
    first = write_tar(service, "demo-1.0.0.tar")
    second = write_tar(service, "other-2.0.0.tar")
    all_files = [*first, *second]
    assert all(path.is_file() for path in all_files)

    results = service.remove_tars(["demo-1.0.0.tar", "other-2.0.0.tar"])

    assert [result.name for result in results] == ["demo-1.0.0.tar", "other-2.0.0.tar"]
    assert all(result.removed for result in results)
    assert all(result.error is None for result in results)
    assert not any(path.exists() for path in all_files)


def test_remove_tars_reports_missing_and_path_separator_names(tmp_path: Path) -> None:
    service = make_service(tmp_path)
    tar, _checksum, _passport = write_tar(service)
    outside = service.dist_dir().parent / "escape.tar"
    outside.write_bytes(b"outside")

    results = service.remove_tars(["missing.tar", "../escape.tar", "sub/demo-1.0.0.tar"])

    assert [result.name for result in results] == [
        "missing.tar",
        "../escape.tar",
        "sub/demo-1.0.0.tar",
    ]
    for result, requested in zip(
        results, ["missing.tar", "../escape.tar", "sub/demo-1.0.0.tar"], strict=True
    ):
        assert result.removed is False
        assert result.error is not None
        assert result.error.code == "tar.not_found"
        assert result.error.params == {"path": requested}
    assert tar.is_file()
    assert outside.is_file()


def test_remove_tars_busy_keeps_tar_untouched(tmp_path: Path) -> None:
    service = make_service(tmp_path)
    tar, checksum, passport = write_tar(service)
    checked: list[str] = []

    def is_busy(name: str) -> bool:
        checked.append(name)
        return True

    results = service.remove_tars([tar.name], is_busy)

    assert checked == [tar.name]
    assert len(results) == 1
    result = results[0]
    assert result.name == tar.name
    assert result.removed is False
    assert result.error is not None
    assert result.error.code == "tar.busy"
    assert result.error.params == {"name": tar.name}
    assert tar.is_file()
    assert checksum.is_file()
    assert passport.is_file()


def test_remove_tars_os_error_returns_tar_failed_for_that_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_service(tmp_path)
    locked, _locked_checksum, _locked_passport = write_tar(service, "locked.tar")
    removable, _removable_checksum, _removable_passport = write_tar(service, "free.tar")
    original_unlink = Path.unlink

    def selective_unlink(self: Path, missing_ok: bool = False) -> None:
        if self.name == "locked.tar":
            raise OSError("locked by another process")
        original_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", selective_unlink)

    results = service.remove_tars(["locked.tar", "free.tar"])

    assert [result.name for result in results] == ["locked.tar", "free.tar"]
    failed = results[0]
    assert failed.removed is False
    assert failed.error is not None
    assert failed.error.code == "tar.failed"
    assert failed.error.params == {
        "name": "locked.tar",
        "reason": "locked by another process",
    }
    assert results[1].removed is True
    assert results[1].error is None
    assert locked.is_file()
    assert not removable.exists()


def test_remove_tars_sidecar_error_after_tar_removed_reports_removed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    service = make_service(tmp_path)
    tar, checksum, passport = write_tar(service)
    original_unlink = Path.unlink

    def selective_unlink(self: Path, missing_ok: bool = False) -> None:
        if self.name == checksum.name:
            raise OSError("checksum is locked")
        original_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", selective_unlink)

    with caplog.at_level("WARNING"):
        results = service.remove_tars([tar.name])

    assert len(results) == 1
    assert results[0].removed is True
    assert results[0].error is None
    assert not tar.exists()
    assert not passport.exists()
    assert checksum.is_file()
    assert "cannot remove tar sidecar" in caplog.text


def test_remove_tars_race_missing_tar_reports_removed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = make_service(tmp_path)
    tar, checksum, passport = write_tar(service)
    original_unlink = Path.unlink

    def racing_unlink(self: Path, missing_ok: bool = False) -> None:
        if self.name == tar.name:
            original_unlink(self, missing_ok=missing_ok)
            raise FileNotFoundError("tar was removed by another process")
        original_unlink(self, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", racing_unlink)

    results = service.remove_tars([tar.name])

    assert len(results) == 1
    assert results[0].removed is True
    assert results[0].error is None
    assert not tar.exists()
    assert not checksum.exists()
    assert not passport.exists()
