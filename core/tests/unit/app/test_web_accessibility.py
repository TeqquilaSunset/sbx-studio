"""Доступность интерфейса: контраст обеих тем, уменьшение движения, высокая контрастность.

Требования: NFR-A11Y-02, NFR-A11Y-03, NFR-A11Y-04.
"""

from __future__ import annotations

import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]


def _theme_tokens(css: str, selector: str) -> dict[str, str]:
    match = re.search(re.escape(selector) + r"\s*\{([^}]*)\}", css)
    assert match is not None, selector
    return dict(re.findall(r"(--[\w-]+):\s*([^;]+);", match.group(1)))


def _luminance(color: str) -> float:
    value = color.strip().lstrip("#")
    if len(value) == 3:
        value = "".join(character * 2 for character in value)
    channels = [int(value[index : index + 2], 16) / 255 for index in (0, 2, 4)]

    def linear(channel: float) -> float:
        return channel / 12.92 if channel <= 0.03928 else ((channel + 0.055) / 1.055) ** 2.4

    red, green, blue = (linear(channel) for channel in channels)
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def _contrast(first: str, second: str) -> float:
    high, low = sorted((_luminance(first), _luminance(second)), reverse=True)
    return (high + 0.05) / (low + 0.05)


def test_text_contrast_meets_4_5_in_both_themes() -> None:
    """NFR-A11Y-02: текст не ниже 4,5:1 в светлой и тёмной темах."""
    css = (REPO_ROOT / "web" / "src" / "index.css").read_text(encoding="utf-8")
    themes = (
        _theme_tokens(css, ":root"),
        _theme_tokens(css, "html[data-theme='dark']"),
    )
    for theme in themes:
        for foreground in ("--fg", "--fg-muted"):
            for background in ("--bg", "--surface", "--surface-2", "--surface-3"):
                assert _contrast(theme[foreground], theme[background]) >= 4.5, (
                    foreground,
                    background,
                )
        for background in ("--bg", "--surface", "--surface-2"):
            assert _contrast(theme["--fg-subtle"], theme[background]) >= 4.5, background
        assert _contrast(theme["--surface"], theme["--fg"]) >= 4.5
        for status in ("--success", "--warning", "--danger"):
            assert _contrast(theme[status], theme[status + "-bg"]) >= 4.5, status
            for background in ("--bg", "--surface", "--surface-2"):
                assert _contrast(theme[status], theme[background]) >= 4.5, (status, background)
        for accent in (
            "--accent-blue",
            "--accent-teal",
            "--accent-plum",
            "--accent-graphite",
        ):
            for background in ("--bg", "--surface", "--surface-2"):
                assert _contrast(theme[accent], theme[background]) >= 4.5, (accent, background)


def test_page_allows_zoom() -> None:
    """NFR-A11Y-02: масштаб до 200 % не запрещён разметкой страницы."""
    html = (REPO_ROOT / "web" / "index.html").read_text(encoding="utf-8")
    viewport = re.search(r'<meta name="viewport" content="([^"]+)"', html)
    assert viewport is not None
    assert "maximum-scale" not in viewport.group(1)
    assert "user-scalable=no" not in viewport.group(1)


def test_reduced_motion_disables_animations_and_transitions() -> None:
    """NFR-A11Y-03: при системном уменьшении движения переходы мгновенные."""
    css = (REPO_ROOT / "web" / "src" / "index.css").read_text(encoding="utf-8")
    assert "@media (prefers-reduced-motion: reduce)" in css
    reduced = css.split("@media (prefers-reduced-motion: reduce)", 1)[1]
    assert "animation-duration: 0.01ms !important" in reduced
    assert "transition-duration: 0.01ms !important" in reduced
    assert "scroll-behavior: auto !important" in reduced


def test_forced_colors_uses_system_colors() -> None:
    """NFR-A11Y-04: в режиме принудительных цветов границы, поверхности и фокус — системные."""
    css = (REPO_ROOT / "web" / "src" / "index.css").read_text(encoding="utf-8")
    assert "@media (forced-colors: active)" in css
    block = css.split("@media (forced-colors: active)", 1)[1]
    for token in ("CanvasText", "Canvas", "ButtonText", "Highlight"):
        assert token in block, token
    # Системные цвета не отключаются, статусные плашки различимы
    assert "forced-color-adjust: none" not in block
    assert "[data-status-badge]" in block


def test_text_scale_main_tokens_not_below_12px() -> None:
    """NFR-A11Y-04: основная шкала текста интерфейса — не мельче 12 px."""
    css = (REPO_ROOT / "web" / "src" / "index.css").read_text(encoding="utf-8")
    for token in ("--text-sm", "--text-base", "--text-md", "--text-lg", "--text-xl"):
        match = re.search(rf"{re.escape(token)}:\s*(\d+)px", css)
        assert match is not None, token
        assert int(match.group(1)) >= 12, token
