"""Имена файлов с тестами уникальны по всему дереву тестов (AGENTS.md)."""

from __future__ import annotations

from collections import Counter
from pathlib import Path


def test_test_file_names_are_unique() -> None:
    tests_root = Path(__file__).resolve().parents[2]
    names = Counter(
        path.name for path in tests_root.rglob("test_*.py") if "__pycache__" not in path.parts
    )
    assert [name for name, count in names.items() if count > 1] == []
