"""Сокрытие значений ключей в журналах, истории и аргументах процессов (NFR-SEC-07, FR-GEN-05)."""

from __future__ import annotations

import base64
import re
from collections.abc import Iterable
from urllib.parse import quote

MASK = "***"
MIN_LENGTH = 4

# Значения, похожие на ключ по виду, скрываются и без регистрации.
_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(sk|ghp|gho|ghu|ghs|ghr|xox[baprs])[-_][A-Za-z0-9]{16,}"), rf"\1-{MASK}"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"), MASK),
    (re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{8,}"), rf"Bearer {MASK}"),
    (
        re.compile(
            r"(?i)\b(bearer|token|api[_-]?key|password|passwd|secret)\s*[:=]\s*['\"]?([^\s'\",;]{8,})"
        ),
        r"\1=" + MASK,
    ),
)


class SecretScrubber:
    """Скрывает зарегистрированные значения и всё, похожее на ключ по виду."""

    def __init__(self) -> None:
        self._values: set[str] = set()

    def register(self, value: str | None) -> bool:
        """Регистрирует значение на время операции; слишком короткое не регистрируется."""
        if not value or len(value) < MIN_LENGTH:
            return False
        self._values.add(value)
        for variant in (base64.b64encode(value.encode()).decode(), quote(value, safe="")):
            if len(variant) >= MIN_LENGTH:
                self._values.add(variant)
        return True

    def forget(self, value: str | None) -> None:
        if not value:
            return
        self._values.discard(value)
        self._values.discard(base64.b64encode(value.encode()).decode())
        self._values.discard(quote(value, safe=""))

    def hide(self, text: str) -> str:
        """Заменяет вхождения зарегистрированных значений и строки, похожие на ключ.

        Длинные значения заменяются первыми, чтобы не оставить хвост составного секрета.
        """
        for value in sorted(self._values, key=len, reverse=True):
            if value in text:
                text = text.replace(value, MASK)
        for pattern, replacement in _PATTERNS:
            text = pattern.sub(replacement, text)
        return text

    def hide_args(self, args: Iterable[str]) -> list[str]:
        """Скрывает значения в аргументах команды: целый аргумент или часть после `=`."""
        hidden = []
        for arg in args:
            name, sep, value = arg.partition("=")
            if arg in self._values:
                hidden.append(MASK)
            elif sep and value in self._values:
                hidden.append(name + sep + MASK)
            else:
                hidden.append(self.hide(arg))
        return hidden

    def contains_registered(self, text: str) -> bool:
        """Ищет зарегистрированное значение в тексте; так работает автотест с маркером."""
        return any(value in text for value in self._values)
