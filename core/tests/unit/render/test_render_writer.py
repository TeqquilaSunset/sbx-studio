"""Тесты записи кита: идемпотентность по хешам, ассеты, удаление лишнего (T-1.6.5)."""

from __future__ import annotations

import os
import time
from pathlib import Path

from sbx_studio.library.models import Image
from sbx_studio.render.render import RenderResult, render_image
from sbx_studio.render.writer import read_manifest_json, verify_kit, write_kit

from .fakes import FAKE_ASSET_CONTENT, mini_catalog


def render() -> RenderResult:
    image = Image.model_validate(
        {
            "schema_version": 1,
            "title": "t",
            "version": "1.0.0",
            "agent": {"kind": "opencode"},
            "tools": ["fake"],
            "server": {"port": 4096},
        }
    )
    return render_image(
        name="demo",
        image=image,
        catalog=mini_catalog(),
        groups=[],
        provider=None,
        certificates=[],
    )


def test_write_creates_files_with_lf(tmp_path: Path) -> None:
    """Первая запись: все файлы кита и render.json, LF без CR."""
    result = render()
    report = write_kit(tmp_path / "kit", result)
    assert sorted(report.written) == [*sorted(result.files), "render.json"]
    assert report.removed == []
    for path in (tmp_path / "kit").rglob("*"):
        if path.is_file():
            payload = path.read_bytes()
            assert b"\r" not in payload
            assert payload.endswith(b"\n")
    manifest = read_manifest_json(tmp_path / "kit")
    assert manifest["image"] == {"name": "demo"}


def test_second_write_changes_nothing(tmp_path: Path) -> None:
    """Повторная запись тех же входов: ни один файл не перезаписан (проверка по хешам)."""
    result = render()
    kit_dir = tmp_path / "kit"
    write_kit(kit_dir, result)
    before = {path: path.stat().st_mtime_ns for path in kit_dir.rglob("*") if path.is_file()}
    time.sleep(0.01)
    report = write_kit(kit_dir, result)
    after = {path: path.stat().st_mtime_ns for path in kit_dir.rglob("*") if path.is_file()}
    assert report.clean
    assert report.unchanged == [*sorted(result.files), "render.json"]
    assert before == after


def test_write_keeps_assets_and_removes_stale(tmp_path: Path) -> None:
    """Каталог assets/ не трогается; лишний файл кита удаляется."""
    result = render()
    kit_dir = tmp_path / "kit"
    (kit_dir / "assets").mkdir(parents=True)
    (kit_dir / "assets" / "keep.tar.gz").write_bytes(FAKE_ASSET_CONTENT)
    (kit_dir / "stale.txt").write_text("stale\n", encoding="utf-8")
    report = write_kit(kit_dir, result)
    assert report.removed == ["stale.txt"]
    assert (kit_dir / "assets" / "keep.tar.gz").read_bytes() == FAKE_ASSET_CONTENT
    assert "assets/keep.tar.gz" not in report.written


def test_verify_kit_matches_hashes(tmp_path: Path) -> None:
    """Проверка по хешам: после записи — истина; после правки файла — ложь."""
    result = render()
    kit_dir = tmp_path / "kit"
    write_kit(kit_dir, result)
    assert verify_kit(kit_dir, result)
    target = kit_dir / "instructions.md"
    original = target.read_bytes()
    os.utime(target, (1, 1))
    target.write_bytes(original + b"tampered\n")
    assert not verify_kit(kit_dir, result)
