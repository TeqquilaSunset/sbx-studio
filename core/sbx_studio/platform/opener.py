"""Открытие адресов системным браузером (FR-PRF-07, T-2.4.9).

Платформенный код: единственное место, где ядро открывает ссылку браузером по
умолчанию. Сбой платформы не роняет операцию — возвращается ``False``.
"""

from __future__ import annotations

import logging
import webbrowser

_logger = logging.getLogger(__name__)


def open_url(url: str) -> bool:
    """Открывает адрес браузером по умолчанию; ``True`` — запрос принят браузером."""
    try:
        return bool(webbrowser.open(url))
    except Exception as error:
        _logger.warning("could not open url in browser: %s", type(error).__name__)
        return False


__all__ = ["open_url"]
