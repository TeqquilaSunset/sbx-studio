"""Скользящая скорость прогресса публикации: окно последних секунд (T-3.13.22)."""

from __future__ import annotations

import pytest

from sbx_studio.registry.operations import _RateWindow


def test_rate_window_uses_last_seconds() -> None:
    window = _RateWindow(window=5.0)

    assert window.add(0.0, 0) is None
    assert window.add(1.0, 100) == pytest.approx(100.0)
    assert window.add(2.0, 100) == pytest.approx(50.0)
    # t=0 вне окна [1, 6], базой становится t=1 (100 байт): 200 / 5 с.
    assert window.add(6.0, 300) == pytest.approx(40.0)
    # После долгой паузы в окне остаётся один отсчёт — скорость неизвестна.
    assert window.add(15.0, 350) is None
