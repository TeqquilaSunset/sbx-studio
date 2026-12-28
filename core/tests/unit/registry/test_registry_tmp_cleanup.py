"""Очистка остатков импорта в ``<data_dir>/registry/tmp`` при старте ядра (T-3.13.18)."""

from __future__ import annotations

import logging
import os
import time
from pathlib import Path

import pytest

from sbx_studio.app.stores_part import build_stores_part
from sbx_studio.library.service import LibraryService
from sbx_studio.registry.operations import REGISTRY_TMP_MAX_AGE_S, cleanup_stale_tmp
from sbx_studio.store.settings import SettingsStore


def _set_mtime(path: Path, mtime: float) -> None:
    os.utime(path, (mtime, mtime))


def test_cleanup_stale_tmp_removes_old_and_keeps_fresh(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    tmp_dir = data_dir / "registry" / "tmp"
    tmp_dir.mkdir(parents=True)
    stale_file = tmp_dir / "op-old-file"
    stale_file.write_text("old", encoding="utf-8")
    stale_dir = tmp_dir / "op-old-dir"
    stale_child = stale_dir / "blob.tar"
    stale_dir.mkdir()
    stale_child.write_text("old", encoding="utf-8")
    fresh_file = tmp_dir / "op-new-file"
    fresh_file.write_text("new", encoding="utf-8")
    mixed_dir = tmp_dir / "op-busy"
    mixed_old = mixed_dir / "old.part"
    mixed_new = mixed_dir / "new.part"
    mixed_dir.mkdir()
    mixed_old.write_text("old", encoding="utf-8")
    mixed_new.write_text("new", encoding="utf-8")
    boundary_file = tmp_dir / "op-boundary"
    boundary_file.write_text("boundary", encoding="utf-8")

    now = 100_000.0
    for path in (stale_file, stale_child, mixed_old):
        _set_mtime(path, now - REGISTRY_TMP_MAX_AGE_S - 1)
    _set_mtime(stale_dir, now - REGISTRY_TMP_MAX_AGE_S - 1)
    _set_mtime(mixed_new, now - 10)
    _set_mtime(mixed_dir, now - REGISTRY_TMP_MAX_AGE_S - 1)
    _set_mtime(fresh_file, now - 10)
    _set_mtime(boundary_file, now - REGISTRY_TMP_MAX_AGE_S)

    removed = cleanup_stale_tmp(data_dir, now=now)

    assert removed == 2
    assert not stale_file.exists()
    assert not stale_dir.exists()
    assert fresh_file.exists()
    assert boundary_file.exists()
    assert mixed_dir.is_dir()
    assert mixed_old.exists() and mixed_new.exists()


def test_cleanup_stale_tmp_without_directory_is_noop(tmp_path: Path) -> None:
    assert cleanup_stale_tmp(tmp_path / "missing") == 0


def test_cleanup_stale_tmp_logs_errors_and_continues(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    data_dir = tmp_path / "data"
    tmp_dir = data_dir / "registry" / "tmp"
    tmp_dir.mkdir(parents=True)
    stale_dir = tmp_dir / "op-locked"
    stale_dir.mkdir()
    (stale_dir / "blob.tar").write_text("old", encoding="utf-8")
    stale_file = tmp_dir / "op-removable"
    stale_file.write_text("old", encoding="utf-8")
    now = 100_000.0
    for path in (stale_dir, stale_dir / "blob.tar", stale_file):
        _set_mtime(path, now - REGISTRY_TMP_MAX_AGE_S - 10)

    def fail_rmtree(_path: Path) -> None:
        raise PermissionError("access denied")

    monkeypatch.setattr("sbx_studio.registry.operations.shutil.rmtree", fail_rmtree)
    with caplog.at_level(logging.WARNING, logger="sbx_studio.registry.operations"):
        removed = cleanup_stale_tmp(data_dir, now=now)

    assert removed == 1
    assert stale_file.exists() is False
    assert stale_dir.exists()
    assert any("PermissionError" in record.getMessage() for record in caplog.records)


def test_build_stores_part_cleans_stale_tmp_on_start(tmp_path: Path) -> None:
    data_dir = tmp_path / "data"
    tmp_dir = data_dir / "registry" / "tmp"
    tmp_dir.mkdir(parents=True)
    stale = tmp_dir / "op-old"
    stale.write_text("old", encoding="utf-8")
    fresh = tmp_dir / "op-new"
    fresh.write_text("new", encoding="utf-8")
    old_mtime = time.time() - REGISTRY_TMP_MAX_AGE_S - 60
    _set_mtime(stale, old_mtime)

    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib", "Test")

    part = build_stores_part(library, data_dir=data_dir)

    assert part.operations is None
    assert not stale.exists()
    assert fresh.exists()
