"""Колесо для PyPI несёт демо-данные внутри пакета (10.12, 10.13).

Дефект из ревью: `fixtures/` лежит вне пакета — без принудительного включения
установленное колесо запускало демо-режим без библиотеки и без записей.
"""

from __future__ import annotations

import tomllib
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]


def test_wheel_carries_demo_data_inside_the_package() -> None:
    pyproject = tomllib.loads((REPO_ROOT / "core" / "pyproject.toml").read_text(encoding="utf-8"))
    forced = pyproject["tool"]["hatch"]["build"]["targets"]["wheel"]["force-include"]
    assert forced["../fixtures/demo-library"] == "sbx_studio/demo_library"
    assert forced["../fixtures/sbx"] == "sbx_studio/demo_records"
    for source in forced:
        assert (REPO_ROOT / "core" / source).is_dir(), source


def test_demo_module_reads_package_data_dirs() -> None:
    source = (REPO_ROOT / "core" / "sbx_studio" / "app" / "demo.py").read_text(encoding="utf-8")
    assert '_package_demo_dir("demo_library")' in source
    assert '"demo_records"' in source
