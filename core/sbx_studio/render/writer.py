"""Запись кита на диск (T-1.6.5) — единственное место пакета render с побочными эффектами.

Повторный рендер без правок не меняет ни одного файла: содержание сравнивается
по байтам, неизменные файлы не перезаписываются. Запись атомарная — общий
помощник `store.atomic` (10.7.4). Файлы `assets/`, на которые результат
рендера больше не ссылается, удаляются; остальные ассеты не трогаются — их
ставит на место шаг загрузки (10.8, п.4).
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import shutil
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

from sbx_studio.render.manifest import build_manifest, manifest_bytes
from sbx_studio.render.render import ASSETS_PREFIX, RENDER_MANIFEST_NAME, RenderResult
from sbx_studio.store.atomic import atomic_write_bytes

#: Имя каталога архива предыдущего рендера рядом с китом (не внутри кита).
PREVIOUS_DIR_NAME = "previous-kit"


@dataclass
class WriteReport:
    """Что сделано с файлами кита; пути — относительные."""

    written: list[str] = field(default_factory=list)
    unchanged: list[str] = field(default_factory=list)
    removed: list[str] = field(default_factory=list)

    @property
    def clean(self) -> bool:
        """Истина, если ни один файл не изменился — повторный рендер без правок."""
        return not self.written and not self.removed


def previous_kit_dir(kit_dir: Path) -> Path:
    """Каталог архива предыдущего рендера: рядом с китом, не внутри него."""
    return kit_dir.parent / PREVIOUS_DIR_NAME


def write_kit(kit_dir: Path, result: RenderResult) -> WriteReport:
    """Записать файлы кита и render.json; возвращает отчёт об изменениях."""
    _snapshot_previous(kit_dir)
    manifest = build_manifest(result)
    targets = {**result.files, RENDER_MANIFEST_NAME: manifest_bytes(manifest).decode("utf-8")}
    report = WriteReport()
    existing = _existing_files(kit_dir)
    existing_assets = _existing_assets(kit_dir)

    for path in sorted(targets):
        content = targets[path]
        _ensure(content)
        target = kit_dir / path
        payload = content.encode("utf-8")
        if path in existing and target.read_bytes() == payload:
            report.unchanged.append(path)
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        _atomic_write(target, payload)
        report.written.append(path)

    for path in sorted(set(existing) - set(targets)):
        (kit_dir / path).unlink()
        report.removed.append(path)
    # Устаревшие ассеты (сменилась закреплённая версия инструмента) удаляются;
    # нужные остаются — их содержимое сверяет шаг загрузки по хешу.
    for path in sorted(existing_assets - {asset.target for asset in result.assets}):
        (kit_dir / path).unlink(missing_ok=True)
        report.removed.append(path)
    report.removed.sort()
    return report


def verify_kit(kit_dir: Path, result: RenderResult, *, with_assets: bool = True) -> bool:
    """Проверка по хешам: содержание на диске совпадает с результатом рендера.

    Ассеты проверяются на наличие и хеш; `with_assets=False` — когда шаг
    загрузки честно пометил ассеты отсутствующими (демо-режим, нет сети).
    """
    manifest = build_manifest(result)
    for path, sha in manifest["outputs"].items():
        actual = _sha256_file(kit_dir / path)
        if actual != sha:
            return False
    if with_assets:
        for asset in result.assets:
            if not _file_matches(kit_dir / asset.target, asset.digest, asset.algorithm):
                return False
    return _sha256_file(kit_dir / RENDER_MANIFEST_NAME) == _sha256_bytes(manifest_bytes(manifest))


def read_manifest_json(kit_dir: Path) -> dict[str, object]:
    """Прочитать render.json последнего рендера; нет файла — OSError у вызывающего."""
    text = (kit_dir / RENDER_MANIFEST_NAME).read_text(encoding="utf-8")
    loaded: dict[str, object] = json.loads(text)
    return loaded


def _snapshot_previous(kit_dir: Path) -> None:
    """Архив предыдущего рендера до перезаписи кита.

    Состояние кита до последнего рендера: прежний render.json и файлы из его
    outputs, существующие на диске. Ассеты не копируются; в отчёт об
    изменениях кита архив не входит. Архив нужен только предпросмотру, поэтому
    ошибка чтения по пути к нему рендер не срывает: архива не будет, а
    недочитанный файл просто в него не попадёт.
    """
    archive = previous_kit_dir(kit_dir)
    try:
        _write_previous(kit_dir, archive)
    except OSError:
        with contextlib.suppress(OSError):
            _remove_path(archive)


def _write_previous(kit_dir: Path, archive: Path) -> None:
    manifest_path = kit_dir / RENDER_MANIFEST_NAME
    if not manifest_path.is_file():
        _remove_path(archive)
        return
    manifest_payload = manifest_path.read_bytes()
    _remove_path(archive)
    archive.mkdir(parents=True, exist_ok=True)
    (archive / RENDER_MANIFEST_NAME).write_bytes(manifest_payload)
    for relative in _manifest_outputs(manifest_payload):
        source = kit_dir / relative
        if not source.is_file():
            continue
        try:
            destination = archive / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, destination)
        except OSError:
            continue


def _manifest_outputs(payload: bytes) -> list[str]:
    """Пути outputs прежнего render.json; битый манифест — без файлов."""
    try:
        loaded = json.loads(payload.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return []
    if not isinstance(loaded, dict):
        return []
    outputs = loaded.get("outputs")
    if not isinstance(outputs, dict):
        return []
    names: list[str] = []
    for name in outputs:
        if not isinstance(name, str) or name.startswith(ASSETS_PREFIX):
            continue
        candidate = PurePosixPath(name)
        if candidate.is_absolute() or ".." in candidate.parts or "\\" in name:
            continue
        names.append(name)
    return sorted(names)


def _remove_path(path: Path) -> None:
    """Удалить каталог или файл по пути, если он есть."""
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path)
    elif path.exists() or path.is_symlink():
        path.unlink()


def _existing_files(kit_dir: Path) -> set[str]:
    """Относительные пути файлов кита; каталог ассетов разбирается отдельно."""
    if not kit_dir.exists():
        return set()
    found: set[str] = set()
    for item in kit_dir.rglob("*"):
        if item.is_file():
            relative = item.relative_to(kit_dir).as_posix()
            if not relative.startswith(ASSETS_PREFIX):
                found.add(relative)
    return found


def _existing_assets(kit_dir: Path) -> set[str]:
    """Относительные пути уже размещённых ассетов (`assets/...`)."""
    if not kit_dir.exists():
        return set()
    assets_dir = kit_dir / ASSETS_PREFIX.rstrip("/")
    if not assets_dir.is_dir():
        return set()
    return {
        item.relative_to(kit_dir).as_posix() for item in assets_dir.rglob("*") if item.is_file()
    }


def _ensure(content: str) -> None:
    """Гарантия детерминизма записи: LF, UTF-8, завершающий перевод строки (10.8)."""
    if "\r" in content:
        raise ValueError("kit file content contains CR; LF required")
    if not content.endswith("\n"):
        raise ValueError("kit file content must end with a newline")


def _atomic_write(target: Path, payload: bytes) -> None:
    atomic_write_bytes(target, payload)


def _file_matches(path: Path, digest: str, algorithm: str) -> bool:
    """Файл на месте и его хеш совпадает с ожидаемым; чтение кусками, не целиком."""
    if not path.is_file():
        return False
    hasher = hashlib.new(algorithm)
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            hasher.update(chunk)
    return hasher.hexdigest() == digest.lower()


def _sha256_file(path: Path) -> str:
    if not path.exists():
        return "missing"
    return _sha256_bytes(path.read_bytes())


def _sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()
