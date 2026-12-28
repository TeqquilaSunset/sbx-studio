"""Утилита сверки покрытия команд sbx 0.1 и 0.2 (T-2.8.8; 8.7, п. 5): разбор таблицы и проверки.

Требование: FR-GEN-13.
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
TOOL_PATH = REPO_ROOT / "tools" / "check_command_coverage.py"


def _load_tool() -> Any:
    spec = importlib.util.spec_from_file_location("check_command_coverage_tool", TOOL_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_paths_routes_and_operations_are_checked() -> None:
    tool = _load_tool()
    routes = tool._load_routes(tool.ROUTER_PATH)
    assert tool._route_exists("/runs", routes)
    assert tool._route_exists("/images/dotnet10/build", routes)
    assert tool._route_exists("/images/...", routes)
    assert tool._route_exists("/", routes)
    assert not tool._route_exists("/missing/page", routes)

    operations = tool._load_ops(tool.OPS_TYPES_PATH)
    assert "image.build" in operations
    assert "profile.launch" in operations
    assert "foo.bar" not in operations

    assert tool._extract_paths("раздел `/runs` и `/images/...`") == ["/runs", "/images/..."]
    assert tool._extract_ops("операции `image.build` и profile.launch") == [
        "image.build",
        "profile.launch",
    ]


def test_row_versions_split_the_column() -> None:
    tool = _load_tool()
    assert tool.CHECKED_VERSIONS == ("0.1", "0.2")
    assert tool._row_versions("0.1") == {"0.1"}
    assert tool._row_versions("0.1 / 0.2") == {"0.1", "0.2"}
    assert tool._row_versions("`0.2`") == {"0.2"}
    # «Потом» и «—» не входят ни в одну проверяемую версию
    assert not tool._row_versions("потом") & set(tool.CHECKED_VERSIONS)
    assert not tool._row_versions("—") & set(tool.CHECKED_VERSIONS)


def test_current_table_is_covered(capsys: pytest.CaptureFixture[str]) -> None:
    tool = _load_tool()
    assert tool.check() == 0
    output = capsys.readouterr().out
    assert "Команд 0.1:" in output
    assert "Команд 0.2:" in output
    assert output.count("Непокрыто: 0") == 2
