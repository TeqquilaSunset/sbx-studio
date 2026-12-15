"""Согласованность шага «Артефакты и контрольные суммы».

Шаг в `.github/workflows/ci.yml` вызывает `tools/ci_artifacts.ps1`;
`tools/ci_local.py` повторяет его средствами Python. Защита от регрессии
P0-дефекта ревью: хешируются только файлы (`core/dist -File`, не
`core/dist/*`), итоговый файл — с переводами строк LF.
"""

from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]


def test_ci_uses_artifacts_script_and_no_inline_glob() -> None:
    """ci.yml вызывает скрипт артефактов и не содержит старого glob-варианта."""
    text = (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    assert "run: tools/ci_artifacts.ps1" in text
    assert "Get-ChildItem core/dist/*" not in text


def test_artifacts_script_hashes_files_only() -> None:
    """Скрипт хеширует только файлы пакета ядра и работает при EAP=stop."""
    text = (REPO_ROOT / "tools" / "ci_artifacts.ps1").read_text(encoding="utf-8")
    assert "Get-ChildItem 'core/dist' -File" in text
    assert "core/dist/*" not in text
    # Служебный .gitignore от uv build — не артефакт, в суммы не попадает.
    assert ".gitignore" in text
    assert "$ErrorActionPreference = 'stop'" in text


def test_ci_local_artifacts_matches_script() -> None:
    """ci_local.py: только файлы, LF вместо os.linesep в SHA256SUMS.txt."""
    text = (REPO_ROOT / "tools" / "ci_local.py").read_text(encoding="utf-8")
    assert "if path.is_file()" in text
    assert '.gitignore' in text
    assert "os.linesep" not in text
    assert 'line + "\\n"' in text
