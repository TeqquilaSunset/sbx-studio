"""Зеркало собранного интерфейса в пакете ядра (`tools/sync_webui.py`).

Шаг задания `build`: без зеркала колесо и заморозка уходят без интерфейса.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]


@pytest.fixture()
def tool(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "sync_webui", REPO_ROOT / "tools" / "sync_webui.py"
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    source = tmp_path / "dist"
    target = tmp_path / "webui"
    source.mkdir()
    target.mkdir()
    (target / "__init__.py").write_text("", encoding="utf-8")
    monkeypatch.setattr(module, "SOURCE", source)
    monkeypatch.setattr(module, "TARGET", target)
    module._source = source
    module._target = target
    return module


def test_sync_copies_and_removes_stale(tool: ModuleType, tmp_path: Path) -> None:
    source, target = tmp_path / "dist", tmp_path / "webui"
    (source / "assets").mkdir()
    (source / "index.html").write_text("new", encoding="utf-8")
    (source / "assets" / "app.js").write_text("1", encoding="utf-8")
    (target / "assets").mkdir()
    (target / "assets" / "old.js").write_text("0", encoding="utf-8")

    assert tool.sync() == tool.EXIT_OK
    assert (target / "index.html").read_text(encoding="utf-8") == "new"
    assert (target / "assets" / "app.js").is_file()
    assert not (target / "assets" / "old.js").exists()
    # Пакет Python не часть сборки
    assert (target / "__init__.py").is_file()
    # Повторная сверка чистая
    assert tool.sync(check_only=True) == tool.EXIT_OK


def test_sync_keeps_pycache_and_init(tool: ModuleType, tmp_path: Path) -> None:
    """Артефакты Python в приёмнике зеркало не удаляет: ядро может держать их открытыми."""
    source, target = tmp_path / "dist", tmp_path / "webui"
    (source / "index.html").write_text("x", encoding="utf-8")
    cache = target / "__pycache__"
    cache.mkdir()
    (cache / "__init__.cpython-312.pyc").write_bytes(b"\x00")

    assert tool.sync() == tool.EXIT_OK
    assert (cache / "__init__.cpython-312.pyc").is_file()
    assert tool.sync(check_only=True) == tool.EXIT_OK


def test_sync_check_reports_mismatch_without_writing(tool: ModuleType, tmp_path: Path) -> None:
    source, target = tmp_path / "dist", tmp_path / "webui"
    (source / "index.html").write_text("x", encoding="utf-8")
    assert tool.sync(check_only=True) == tool.EXIT_MISMATCH
    assert not (target / "index.html").exists()


def test_sync_without_build_fails(tool: ModuleType, tmp_path: Path) -> None:
    assert tool.sync() == tool.EXIT_OK  # пустой источник — пустое зеркало
    (tmp_path / "dist").rmdir()
    assert tool.sync() == tool.EXIT_NO_SOURCE
