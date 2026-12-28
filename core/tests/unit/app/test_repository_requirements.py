"""Требования процесса и сборки.

Требования: NFR-MAINT-04, NFR-MAINT-05, NFR-MAINT-06, NFR-MAINT-07, NFR-SEC-12,
NFR-PKG-01, NFR-CMP-01.

Проверяется то, что закреплено конфигурацией репозитория: конвейер (стиль, типы,
проверки безопасности зависимостей), сквозные сценарии, чек-лист ручной матрицы,
нумерованные решения, цели сборки Windows.
"""

from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]


def test_ci_runs_style_and_type_checks() -> None:
    """NFR-MAINT-06: линтеры, форматтеры и проверка типов в конвейере."""
    workflow = (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    for command in (
        "markdownlint-cli2",
        "uv run ruff check .",
        "uv run ruff format --check .",
        "uv run mypy",
        "uv run lint-imports",
        "uv run pytest",
        "pnpm lint",
        "pnpm typecheck",
        "pnpm format:check",
    ):
        assert command in workflow, command


def test_ci_checks_lockfiles_and_dependency_audits() -> None:
    """NFR-SEC-12: файлы блокировки и проверка известных уязвимостей в конвейере."""
    for relative in ("core/uv.lock", "web/pnpm-lock.yaml", "desktop/pnpm-lock.yaml"):
        assert (REPO_ROOT / relative).is_file(), relative
    workflow = (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    for command in (
        "uv lock --check",
        "pip-audit",
        "pnpm --dir web audit",
        "pnpm --dir desktop audit",
    ):
        assert command in workflow, command


def test_e2e_scenarios_exist_and_run_in_ci() -> None:
    """NFR-MAINT-04: сквозные сценарии интерфейса в демо-режиме."""
    assert list((REPO_ROOT / "web" / "e2e").glob("*.spec.ts"))
    assert list((REPO_ROOT / "web" / "e2e" / "real").glob("*.spec.ts"))
    package = (REPO_ROOT / "web" / "package.json").read_text(encoding="utf-8")
    assert '"e2e"' in package and '"e2e:real"' in package
    workflow = (REPO_ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    assert "pnpm e2e" in workflow and "pnpm e2e:real" in workflow


def test_manual_matrix_checklist_exists() -> None:
    """NFR-MAINT-05: чек-лист ручной матрицы перед выпуском."""
    roadmap = (REPO_ROOT / "docs" / "08-roadmap.md").read_text(encoding="utf-8")
    assert "## 8.4 Ручная матрица проверки с настоящим `sbx`" in roadmap
    assert "| № | Сценарий | Ожидание |" in roadmap


def test_decisions_are_numbered_and_design_document_exists() -> None:
    """NFR-MAINT-07: решения нумерованы отдельным документом, есть техдизайн."""
    decisions = (REPO_ROOT / "docs" / "00-decisions.md").read_text(encoding="utf-8")
    assert "| D-01 |" in decisions
    assert "| D-02 |" in decisions
    assert (REPO_ROOT / "docs" / "10-technical-design.md").is_file()


def test_windows_packaging_targets_and_user_installer_config() -> None:
    """NFR-PKG-01, NFR-CMP-01: установщик для пользователя и portable x64 (Windows)."""
    config = (REPO_ROOT / "desktop" / "electron-builder.yml").read_text(encoding="utf-8")
    assert "target: nsis" in config
    assert "target: zip" in config
    assert config.count("- x64") >= 2
    assert "requestedExecutionLevel: asInvoker" in config
    assert "oneClick: false" in config
    assert "perMachine: false" in config
    assert "allowElevation: false" in config
