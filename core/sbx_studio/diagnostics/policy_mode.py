"""Режим глобальной политики сети из текста проверки ``global-network-policy``.

Один разбор для всех читателей отчёта ``sbx diagnose``: строки «Доктора»,
мастера первого запуска и экрана «Сеть» — чтобы три места не расходились в
толковании одного сообщения.
"""

from __future__ import annotations

import re

#: Режим в тексте проверки: «initialized (deny-all)» (проба v0.56, справка 7.3).
_POLICY_MODE_PATTERN = re.compile(r"initialized\s*\(([^)]+)\)", re.IGNORECASE)
_POLICY_NOT_INITIALIZED_MARKERS = (
    "not initialized",
    "uninitialized",
    "not configured",
    "no policy",
    "no global",
)

#: Режимы, которые знает ``sbx policy init``.
POLICY_MODES: tuple[str, ...] = ("deny-all", "allow-all", "balanced")
NOT_INITIALIZED = "not_initialized"
UNKNOWN = "unknown"


def policy_mode_from_message(message: str) -> str:
    """Режим из сообщения проверки; нераспознанное — ``unknown``."""
    text = message.strip()
    lower = text.lower()
    match = _POLICY_MODE_PATTERN.search(text)
    if match is not None:
        mode = match.group(1).strip().lower()
        if mode:
            return mode
    if any(marker in lower for marker in _POLICY_NOT_INITIALIZED_MARKERS):
        return NOT_INITIALIZED
    for mode in POLICY_MODES:
        if mode in lower:
            return mode
    return lower or UNKNOWN


__all__ = [
    "NOT_INITIALIZED",
    "POLICY_MODES",
    "UNKNOWN",
    "policy_mode_from_message",
]
