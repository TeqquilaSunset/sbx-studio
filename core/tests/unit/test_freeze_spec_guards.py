"""Защитные маркеры спецификации PyInstaller и шага артефактов (P2-4 ревью, NFR-PKG-03).

Спека не импортируется как Python-модуль (исполняется PyInstaller'ом с
глобальными Analysis/EXE), поэтому проверяем текстом: предупреждение при
подмене точки входа ``SBX_FREEZE_ENTRY`` и падение с внятной ошибкой, если
``web/dist`` не собран. До правки обе защиты отсутствовали.
"""

from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
SPEC = REPO_ROOT / "packaging" / "sbx-studio-core.spec"


def test_spec_warns_on_entry_override() -> None:
    """Подмена точки входа печатает предупреждение — не остаётся незамеченной."""
    text = SPEC.read_text(encoding="utf-8")
    assert "WARNING: SBX_FREEZE_ENTRY is set" in text
    assert "print(" in text


def test_spec_fails_without_web_dist() -> None:
    """Без web/dist и без SBX_FREEZE_ENTRY сборка падает с внятной ошибкой."""
    text = SPEC.read_text(encoding="utf-8")
    assert "web interface build not found" in text
    assert "raise SystemExit" in text


def test_spec_keeps_webui_layout_and_entry() -> None:
    """Укладка интерфейса в sbx_studio/webui и точка входа настоящего ядра на месте."""
    text = SPEC.read_text(encoding="utf-8")
    assert '"sbx_studio/webui"' in text
    assert "sbx_studio" in text and "cli.py" in text
