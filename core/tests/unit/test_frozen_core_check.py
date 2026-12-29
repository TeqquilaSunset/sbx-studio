"""Проверка состава заморозки (`tools/check_frozen_core.py`) и защита спецификации.

Дефект сборки 27.12.2026: PyInstaller не собрал `winpty-agent.exe` из pywinpty,
и в замороженном ядре любая PtySession падала WinptyError. Здесь проверяется,
что спецификация кладёт exe-файлы, а шаг build их наличие проверяет.
"""

from __future__ import annotations

import importlib.util
import os
import subprocess
import sys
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


def _run_with_single_byte_streams(root: Path) -> subprocess.CompletedProcess[bytes]:
    """Скрипт отдельным процессом, стандартные потоки — в cp1252, как в задании
    build конвейера на раннере Windows."""
    env = {**os.environ, "PYTHONIOENCODING": "cp1252", "PYTHONUTF8": "0"}
    return subprocess.run(
        [
            sys.executable,
            str(REPO_ROOT / "tools" / "check_frozen_core.py"),
            str(root),
        ],
        capture_output=True,
        env=env,
        check=False,
    )


def test_messages_survive_single_byte_streams(tmp_path: Path) -> None:
    """Конвейер GitHub 28.12.2026: потоки в cp1252, кириллица сообщения роняла
    проверку после успешной сборки."""
    done = _run_with_single_byte_streams(_fake_bundle(tmp_path / "ok", agent=True))
    assert done.returncode == 0, done.stderr
    assert "состав замороженного ядра в порядке" in done.stdout.decode("utf-8")


def test_failure_report_survives_single_byte_streams(tmp_path: Path) -> None:
    done = _run_with_single_byte_streams(_fake_bundle(tmp_path / "bad", agent=False))
    assert done.returncode == 1
    report = done.stderr.decode("utf-8")
    assert "в замороженном ядре нет файлов pywinpty" in report
    assert "winpty-agent.exe" in report
