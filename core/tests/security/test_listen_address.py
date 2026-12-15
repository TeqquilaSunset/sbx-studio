"""Адрес слушания: запуск с адресом, отличным от `127.0.0.1`, отклоняется.

Пункты 10.4.4 и NFR-SEC-01: настройка иного адреса отсутствует; флаг источника
разработки недоступен в замороженной сборке.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from sbx_studio.app.config import EXIT_USAGE, AppConfig, ConfigError
from sbx_studio.cli import main


def test_non_loopback_host_rejected(tmp_path: Path) -> None:
    with pytest.raises(ConfigError):
        AppConfig.create(host="0.0.0.0", data_dir=tmp_path)


def test_localhost_host_also_rejected(tmp_path: Path) -> None:
    # NFR-SEC-01: слушается только 127.0.0.1, даже localhost недостаточен.
    with pytest.raises(ConfigError):
        AppConfig.create(host="localhost", data_dir=tmp_path)


def test_cli_serve_returns_usage_exit_code(tmp_path: Path) -> None:
    code = main(["serve", "--host", "0.0.0.0", "--data-dir", str(tmp_path)])
    assert code == EXIT_USAGE


def test_rejection_happens_before_data_layout(tmp_path: Path) -> None:
    # Проверка адреса идёт до всего остального: каталог данных не создаётся.
    data_dir = tmp_path / "data"
    main(["serve", "--host", "0.0.0.0", "--data-dir", str(data_dir)])
    assert not data_dir.exists()


def test_loopback_host_accepted(tmp_path: Path) -> None:
    config = AppConfig.create(host="127.0.0.1", data_dir=tmp_path)
    assert config.host == "127.0.0.1"


def test_dev_origin_unavailable_in_frozen_build(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    with pytest.raises(ConfigError):
        AppConfig.create(data_dir=tmp_path, dev_origin="http://localhost:5173")


def test_dev_origin_allowed_without_frozen(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "frozen", False, raising=False)
    config = AppConfig.create(data_dir=tmp_path, dev_origin="http://localhost:5173")
    assert config.dev_origin == "http://localhost:5173"


def test_dev_origin_must_be_absolute_url(tmp_path: Path) -> None:
    with pytest.raises(ConfigError):
        AppConfig.create(data_dir=tmp_path, dev_origin="localhost:5173")
