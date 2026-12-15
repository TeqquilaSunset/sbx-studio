"""Тесты записи кита: идемпотентность по хешам, ассеты, удаление лишнего (T-1.6.5)."""

from __future__ import annotations

import os
import time
from pathlib import Path

import pytest

from sbx_studio.library.models import Image
from sbx_studio.render.render import RenderResult, render_image
from sbx_studio.render.writer import read_manifest_json, verify_kit, write_kit

from .fakes import AGENT_ASSET_CONTENT, FAKE_ASSET_CONTENT, FAKE_ASSET_DIGEST, mini_catalog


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


def test_write_keeps_referenced_asset_and_removes_stale(tmp_path: Path) -> None:
    """Ссылка результата сохраняет ассет, нессылочные файлы `assets/` удаляются.

    До правки устаревшие ассеты (сменилась закреплённая версия инструмента)
    оставались в ките навсегда.
    """
    result = render()
    kit_dir = tmp_path / "kit"
    kept = next(asset.target for asset in result.assets)
    (kit_dir / kept).parent.mkdir(parents=True)
    (kit_dir / kept).write_bytes(FAKE_ASSET_CONTENT)
    (kit_dir / "assets" / "stale.tar.gz").write_bytes(FAKE_ASSET_CONTENT)
    (kit_dir / "stale.txt").write_text("stale\n", encoding="utf-8")
    report = write_kit(kit_dir, result)
    assert report.removed == ["assets/stale.tar.gz", "stale.txt"]
    assert (kit_dir / kept).read_bytes() == FAKE_ASSET_CONTENT
    assert "assets/stale.tar.gz" not in report.written
    # Повторная запись: удалять больше нечего, отчёт чистый.
    assert write_kit(kit_dir, result).clean


def test_verify_kit_matches_hashes(tmp_path: Path) -> None:
    """Проверка по хешам: файлы и ассеты; отсутствие или порча ассета — ложь."""
    result = render()
    kit_dir = tmp_path / "kit"
    write_kit(kit_dir, result)
    # Без ассетов на диске проверка с ассетами — ложь, без них — истина
    # (демо-режим: ассеты честно помечены отсутствующими, NFR-PKG-05).
    assert not verify_kit(kit_dir, result)
    assert verify_kit(kit_dir, result, with_assets=False)
    for asset in result.assets:
        asset_path = kit_dir / asset.target
        asset_path.parent.mkdir(parents=True, exist_ok=True)
        asset_path.write_bytes(
            FAKE_ASSET_CONTENT if asset.digest == FAKE_ASSET_DIGEST else AGENT_ASSET_CONTENT
        )
    assert verify_kit(kit_dir, result)
    target = kit_dir / "instructions.md"
    original = target.read_bytes()
    os.utime(target, (1, 1))
    target.write_bytes(original + b"tampered\n")
    assert not verify_kit(kit_dir, result)
    target.write_bytes(original)
    (kit_dir / next(iter(result.assets)).target).write_bytes(b"tampered payload")
    assert not verify_kit(kit_dir, result)  # хеш ассета не совпал


@pytest.mark.skipif(os.name != "nt", reason="предел 260 символов актуален только на Windows")
def test_write_and_verify_with_extended_length_root(tmp_path: Path) -> None:
    r"""Кит пишется по корню с префиксом `\?\`: компоновка снимает корень через long_path.

    Пакет render не импортирует platform (контракт «render — чистая функция»):
    префикс ставит тот, кто передаёт каталог (RenderGateway), писатель не ломает
    prefixed-пути — with_suffix, замена и чтение сохраняют `\?\`.
    """
    from sbx_studio.platform.paths import long_path

    deep = tmp_path
    for _ in range(3):
        deep = deep / ("k" * 100)
    assert len(str(deep)) > 260
    result = render()
    kit_dir = Path(long_path(deep))
    report = write_kit(kit_dir, result)
    assert report.removed == []
    assert Path(long_path(deep / "kit.yaml")).is_file()
    assert verify_kit(kit_dir, result, with_assets=False)
    assert write_kit(kit_dir, result).clean  # повторная запись ничего не меняет
