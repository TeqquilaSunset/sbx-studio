"""Конфигурация запуска: проверка аргументов, источник пропуска запуска (T-1.2.1)."""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.app.config import BOOTSTRAP_ENV, EXIT_USAGE, AppConfig, ConfigError


def test_defaults_are_loopback_and_free_port(tmp_path: Path) -> None:
    config = AppConfig.create(data_dir=tmp_path)
    assert config.host == "127.0.0.1"
    assert config.port == 0
    assert config.demo is False
    assert config.dev_origin is None
    assert config.parent_pid is None


def test_bootstrap_source_is_env_when_set(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv(BOOTSTRAP_ENV, "token")
    config = AppConfig.create(data_dir=tmp_path)
    assert config.bootstrap_source == "env"


def test_bootstrap_source_is_file_without_env(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv(BOOTSTRAP_ENV, raising=False)
    config = AppConfig.create(data_dir=tmp_path)
    assert config.bootstrap_source == "file"


@pytest.mark.parametrize("port", [-1, 65536, 70000])
def test_port_bounds_rejected(port: int, tmp_path: Path) -> None:
    with pytest.raises(ConfigError):
        AppConfig.create(port=port, data_dir=tmp_path)


@pytest.mark.parametrize("parent_pid", [0, -5])
def test_parent_pid_must_be_positive(parent_pid: int, tmp_path: Path) -> None:
    with pytest.raises(ConfigError):
        AppConfig.create(parent_pid=parent_pid, data_dir=tmp_path)


def test_parent_pid_accepted(tmp_path: Path) -> None:
    config = AppConfig.create(parent_pid=1234, data_dir=tmp_path)
    assert config.parent_pid == 1234


def test_demo_flag_stored(tmp_path: Path) -> None:
    config = AppConfig.create(demo=True, data_dir=tmp_path)
    assert config.demo is True


def test_exit_usage_is_two() -> None:
    # Код выхода непригодных аргументов зафиксирован спецификацией (10.3.2).
    assert EXIT_USAGE == 2


def test_config_error_message_names_the_problem(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match=r"0\.0\.0\.0"):
        AppConfig.create(host="0.0.0.0", data_dir=tmp_path)
