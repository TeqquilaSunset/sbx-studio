"""Дымовой тест: пакет импортируется, версия совпадает с pyproject.toml."""

from __future__ import annotations

import tomllib
from pathlib import Path

import sbx_studio

PYPROJECT = Path(__file__).resolve().parents[2] / "pyproject.toml"


def test_version_matches_pyproject() -> None:
    """Версия пакета совпадает с версией проекта в pyproject.toml."""
    with PYPROJECT.open("rb") as handle:
        project = tomllib.load(handle)["project"]

    assert sbx_studio.__version__ == project["version"]
