"""Тесты записи кита: идемпотентность по хешам, ассеты, удаление лишнего (T-1.6.5)."""

from __future__ import annotations

import os
import shutil
import time
from dataclasses import replace
from pathlib import Path

import pytest

from sbx_studio.library.models import Image
from sbx_studio.render.render import RenderResult, render_image
from sbx_studio.render.writer import (
    PREVIOUS_DIR_NAME,
    read_manifest_json,
    verify_kit,
    write_kit,
)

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


def _snapshot(root: Path) -> dict[str, bytes]:
    return {
        path.relative_to(root).as_posix(): path.read_bytes()
        for path in root.rglob("*")
        if path.is_file()
    }


def test_first_write_leaves_no_previous_archive(tmp_path: Path) -> None:
    """Первый рендер: архива предыдущего рендера нет."""
    kit_dir = tmp_path / "image" / "kit"
    write_kit(kit_dir, render())
    assert kit_dir.is_dir()
    assert not (kit_dir.parent / PREVIOUS_DIR_NAME).exists()


def test_first_write_removes_stale_previous_archive(tmp_path: Path) -> None:
    """Первый рендер (в ките нет render.json): прежний архив удаляется."""
    kit_dir = tmp_path / "image" / "kit"
    archive = kit_dir.parent / PREVIOUS_DIR_NAME
    archive.mkdir(parents=True)
    (archive / "old.txt").write_text("old\n", encoding="utf-8")
    write_kit(kit_dir, render())
    assert not archive.exists()


def test_second_write_archives_first_render(tmp_path: Path) -> None:
    """Второй рендер с правками: архив — файлы и render.json первого рендера."""
    kit_dir = tmp_path / "image" / "kit"
    first = render()
    write_kit(kit_dir, first)
    first_state = _snapshot(kit_dir)
    archive = kit_dir.parent / PREVIOUS_DIR_NAME
    archive.mkdir()
    (archive / "stale.txt").write_bytes(b"stale\n")

    second = replace(
        first,
        files={**first.files, "instructions.md": first.files["instructions.md"] + "new\n"},
    )
    report = write_kit(kit_dir, second)

    assert _snapshot(archive) == first_state
    assert (kit_dir / "instructions.md").read_bytes().endswith(b"new\n")
    assert report.written == ["instructions.md", "render.json"]
    all_paths = report.written + report.unchanged + report.removed
    assert all("previous-kit" not in path for path in all_paths)


def test_repeat_write_archives_current_state(tmp_path: Path) -> None:
    """Повторный рендер без правок: архив равен текущему киту."""
    kit_dir = tmp_path / "image" / "kit"
    result = render()
    write_kit(kit_dir, result)
    first_state = _snapshot(kit_dir)
    write_kit(kit_dir, result)
    archive = kit_dir.parent / PREVIOUS_DIR_NAME
    assert _snapshot(archive) == first_state
    assert _snapshot(kit_dir) == first_state


def test_archive_keeps_file_removed_from_new_render(tmp_path: Path) -> None:
    """Файл, исчезнувший из нового рендера, остаётся в архиве и уходит из кита."""
    kit_dir = tmp_path / "image" / "kit"
    base = render()
    first = replace(base, files={**base.files, "extra.md": "extra\n"})
    write_kit(kit_dir, first)
    report = write_kit(kit_dir, base)

    archive = kit_dir.parent / PREVIOUS_DIR_NAME
    assert (archive / "extra.md").read_bytes() == b"extra\n"
    assert not (kit_dir / "extra.md").exists()
    assert report.removed == ["extra.md"]
    assert report.written == ["render.json"]


def test_archive_does_not_copy_assets(tmp_path: Path) -> None:
    """Ассеты кита в архив не копируются: только файлы из outputs манифеста."""
    kit_dir = tmp_path / "image" / "kit"
    result = render()
    write_kit(kit_dir, result)
    asset = result.assets[0].target
    asset_path = kit_dir / asset
    asset_path.parent.mkdir(parents=True, exist_ok=True)
    asset_path.write_bytes(b"asset payload")
    write_kit(kit_dir, result)

    archive = kit_dir.parent / PREVIOUS_DIR_NAME
    assert not (archive / asset).exists()
    assert _snapshot(archive) == {
        relative: payload
        for relative, payload in _snapshot(kit_dir).items()
        if not relative.startswith("assets/")
    }


def test_archive_file_is_replaced_by_directory(tmp_path: Path) -> None:
    """По пути архива лежал файл — заменён каталогом архива."""
    kit_dir = tmp_path / "image" / "kit"
    write_kit(kit_dir, render())
    archive = kit_dir.parent / PREVIOUS_DIR_NAME
    archive.write_bytes(b"not a directory")
    write_kit(kit_dir, render())
    assert archive.is_dir()
    assert (archive / "render.json").is_file()
    assert (archive / "kit.yaml").is_file()


def _lock_first_read(monkeypatch: pytest.MonkeyPatch, path: Path) -> None:
    """Первое чтение path через read_bytes (оно же — первое в write_kit) даёт ошибку."""
    read_bytes = Path.read_bytes
    locked = {"done": False}

    def flaky(self: Path) -> bytes:
        if self == path and not locked["done"]:
            locked["done"] = True
            raise PermissionError("file is locked")
        return read_bytes(self)

    monkeypatch.setattr(Path, "read_bytes", flaky)


def test_unreadable_old_manifest_does_not_break_render(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Прежний render.json не читается: рендер записывает кит, архива нет."""
    kit_dir = tmp_path / "image" / "kit"
    write_kit(kit_dir, render())
    archive = kit_dir.parent / PREVIOUS_DIR_NAME
    _lock_first_read(monkeypatch, kit_dir / "render.json")

    report = write_kit(kit_dir, render())

    assert report.clean
    assert (kit_dir / "kit.yaml").is_file()
    assert not archive.exists()


def test_unreadable_old_file_is_skipped_in_archive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Один файл прежнего кита не копируется: его нет в архиве, остальные — есть."""
    kit_dir = tmp_path / "image" / "kit"
    first = render()
    write_kit(kit_dir, first)
    locked_source = (kit_dir / "instructions.md").resolve()
    copyfile = shutil.copyfile

    def flaky(source: Path | str, destination: Path | str) -> Path | str:
        if Path(source).resolve() == locked_source:
            raise PermissionError("file is locked")
        return copyfile(source, destination)

    monkeypatch.setattr(shutil, "copyfile", flaky)
    second = replace(first, files={**first.files, "kit.yaml": first.files["kit.yaml"] + "# new\n"})

    write_kit(kit_dir, second)

    archive = kit_dir.parent / PREVIOUS_DIR_NAME
    assert (archive / "render.json").is_file()
    assert (archive / "kit.yaml").read_bytes() == first.files["kit.yaml"].encode("utf-8")
    assert not (archive / "instructions.md").exists()
    assert (kit_dir / "kit.yaml").read_bytes().endswith(b"# new\n")
