"""Каталог данных и раскладка (T-1.2.1, раздел 5.1)."""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.app.paths import AppPaths, default_data_dir


def test_default_data_dir_uses_local_appdata(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOCALAPPDATA", r"C:\Users\demo\AppData\Local")
    assert default_data_dir() == Path(r"C:\Users\demo\AppData\Local\sbx-studio")


def test_default_data_dir_falls_back_without_local_appdata(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LOCALAPPDATA", raising=False)
    fallback = default_data_dir()
    assert fallback.name == "sbx-studio"
    assert ".local" in str(fallback)


def test_layout_creates_required_subdirs(tmp_path: Path) -> None:
    paths = AppPaths.for_data_dir(tmp_path / "data")
    paths.ensure()

    assert (tmp_path / "data" / "run").is_dir()
    assert (tmp_path / "data" / "logs").is_dir()
    assert (tmp_path / "data" / "logs" / "operations").is_dir()
    assert (tmp_path / "data" / "history").is_dir()


def test_file_locations(tmp_path: Path) -> None:
    paths = AppPaths.for_data_dir(tmp_path)

    assert paths.settings_file == tmp_path / "settings.json"
    assert paths.instance_file == tmp_path / "run" / "instance.json"
    assert paths.bootstrap_file == tmp_path / "run" / "bootstrap.token"
    assert paths.app_log_file == tmp_path / "logs" / "app.log"
    assert paths.operations_logs_dir == tmp_path / "logs" / "operations"
    assert paths.history_dir == tmp_path / "history"


def test_ensure_is_idempotent(tmp_path: Path) -> None:
    paths = AppPaths.for_data_dir(tmp_path)
    paths.ensure()
    paths.ensure()  # повторный вызов не падает
    assert (tmp_path / "logs" / "operations").is_dir()
