"""Проверка состава заморозки (`tools/check_frozen_core.py`) и защита спецификации.

Дефект сборки 27.12.2026: PyInstaller не собрал `winpty-agent.exe` из pywinpty,
и в замороженном ядре любая PtySession падала WinptyError. Здесь проверяется,
что спецификация кладёт exe-файлы, а шаг build их наличие проверяет.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType

REPO_ROOT = Path(__file__).resolve().parents[3]


def _load_tool() -> ModuleType:
    path = REPO_ROOT / "tools" / "check_frozen_core.py"
    spec = importlib.util.spec_from_file_location("check_frozen_core", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _fake_bundle(root: Path, *, agent: bool = True) -> Path:
    winpty = root / "_internal" / "winpty"
    winpty.mkdir(parents=True)
    files = {
        "OpenConsole.exe": "console",
        "winpty.dll": "dll",
        "conpty.dll": "dll",
        "_winpty.cp312-win_amd64.pyd": "pyd",
    }
    if agent:
        files["winpty-agent.exe"] = "agent"
    for name, content in files.items():
        (winpty / name).write_text(content, encoding="utf-8")
    return root


def test_spec_collects_winpty_executables() -> None:
    """Спецификация заморозки кладёт exe-файлы pywinpty в datas."""
    text = (REPO_ROOT / "packaging" / "sbx-studio-core.spec").read_text(encoding="utf-8")
    assert 'collect_data_files("winpty", includes=["*.exe"])' in text


def test_build_job_checks_frozen_core() -> None:
    """Шаг проверки состава заморозки есть и в ci.yml, и в локальном конвейере."""
    ci = (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    local = (REPO_ROOT / "tools" / "ci_local.py").read_text(encoding="utf-8")
    assert "tools/check_frozen_core.py dist/core/sbx-studio-core" in ci
    assert "tools/check_frozen_core.py" in local


def test_missing_agent_is_reported(tmp_path: Path) -> None:
    tool = _load_tool()
    root = _fake_bundle(tmp_path, agent=False)
    missing = tool.missing_files(root)
    assert missing == ["_internal/winpty/winpty-agent.exe"]
    assert tool.main([str(root)]) == 1


def test_complete_bundle_passes(tmp_path: Path) -> None:
    tool = _load_tool()
    root = _fake_bundle(tmp_path, agent=True)
    assert tool.missing_files(root) == []
    assert tool.main([str(root)]) == 0


def test_empty_file_is_missing(tmp_path: Path) -> None:
    tool = _load_tool()
    root = _fake_bundle(tmp_path, agent=True)
    (root / "_internal" / "winpty" / "winpty-agent.exe").write_bytes(b"")
    assert "internal/winpty/winpty-agent.exe" in tool.missing_files(root)[0]
