"""Сокрытие значений ключей в журналах, истории и аргументах процессов (NFR-SEC-07, FR-GEN-05)."""

from __future__ import annotations

import base64
import re
from collections.abc import Iterable
from urllib.parse import quote

MASK = "***"
MIN_LENGTH = 4
# С какой длины значение скрывается независимо от регистра: у короткого слова слишком
# легко случайно совпасть с обрывком хеша или идентификатора в журнале.
CASE_INSENSITIVE_MIN_LENGTH = 12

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
    (
        re.compile(r"(?i)\b((?:proxy-)?authorization)(\s*[:=]\s*)(basic|bearer)(\s+)([^\s'\",;]+)"),
        r"\1\2\3\4" + MASK,
    ),
    (
        re.compile(r"(?i)\b(proxy-authorization)(\s*[:=]\s*)(?!basic\s|bearer\s)([^\s'\",;]+)"),
        r"\1\2" + MASK,
    ),
)


def _hide_header_value(value: str) -> str:
    """Значение заголовка: часть после первого `:` или `=` заменяется маркером."""
    for separator in (":", "="):
        name, found, rest = value.partition(separator)
        if found and name and rest.strip():
            if separator == ":":
                return f"{name}: {MASK}"
            return f"{name}={MASK}"
    return value


def _variants(value: str) -> tuple[str, ...]:
    """Кодирования того же значения, которые процесс или журнал могут напечатать."""
    encoded = value.encode()
    found = {value}
    for variant in (
        base64.b64encode(encoded).decode(),
        base64.urlsafe_b64encode(encoded).decode(),
        quote(value, safe=""),
        encoded.hex(),
    ):
        if len(variant) >= MIN_LENGTH:
            found.add(variant)
    return tuple(sorted(found))


class SecretScrubber:
    """Скрывает зарегистрированные значения и всё, похожее на ключ по виду."""

    def __init__(self) -> None:
        self._values: set[str] = set()
        self._folded: re.Pattern[str] | None = None

    def register(self, value: str | None) -> bool:
        """Регистрирует значение на время операции; слишком короткое не регистрируется."""
        if not value or len(value) < MIN_LENGTH:
            return False
        self._values.update(_variants(value))
        self._folded = None
        return True

    def forget(self, value: str | None) -> None:
        if not value:
            return
        self._values.difference_update(_variants(value))
        self._folded = None

    def _case_insensitive(self) -> re.Pattern[str] | None:
        """Общий шаблон длинных значений без учёта регистра; собирается один раз."""
        if self._folded is None:
            long_values = [
                re.escape(value)
                for value in sorted(self._values, key=len, reverse=True)
                if len(value) >= CASE_INSENSITIVE_MIN_LENGTH
            ]
            self._folded = re.compile("|".join(long_values), re.IGNORECASE) if long_values else None
        return self._folded

    def hide(self, text: str) -> str:
        """Заменяет вхождения зарегистрированных значений и строки, похожие на ключ.

        Длинные значения заменяются первыми, чтобы не оставить хвост составного секрета;
        значения от `CASE_INSENSITIVE_MIN_LENGTH` символов — в любом регистре.
        """
        for value in sorted(self._values, key=len, reverse=True):
            if value in text:
                text = text.replace(value, MASK)
        folded = self._case_insensitive()
        if folded is not None:
            text = folded.sub(MASK, text)
        for pattern, replacement in _PATTERNS:
            text = pattern.sub(replacement, text)
        return text

    def hide_args(self, args: Iterable[str]) -> list[str]:
        """Скрывает значения в аргументах команды: целый аргумент, часть после `=`, заголовки.

        Значение после флага ``--header``/``--headers`` (и в форме ``--header=…``)
        скрывается целиком после первого `:` или `=`: ключ заголовка остаётся.
        """
        hidden: list[str] = []
        header_next = False
        for arg in args:
            if header_next:
                header_next = False
                if ":" in arg or "=" in arg:
                    hidden.append(_hide_header_value(arg))
                else:
                    hidden.append(self.hide(arg))
                continue
            if arg in ("--header", "--headers"):
                header_next = True
                hidden.append(arg)
                continue
            name, sep, value = arg.partition("=")
            if name in ("--header", "--headers") and sep:
                hidden.append(name + sep + _hide_header_value(value))
            elif arg in self._values:
                hidden.append(MASK)
            elif sep and value in self._values:
                hidden.append(name + sep + MASK)
            else:
                hidden.append(self.hide(arg))
        return hidden

    def contains_registered(self, text: str) -> bool:
        """Ищет зарегистрированное значение или строку, похожую на ключ.

        Так работает автотест с маркером; архив включает сокрытие и для
        незарегистрированных заголовков вроде ``Authorization: Basic …``.
        """
        if any(value in text for value in self._values):
            return True
        folded = self._case_insensitive()
        if folded is not None and folded.search(text) is not None:
            return True
        return any(pattern.search(text) for pattern, _ in _PATTERNS)


#: Статический фильтр для аргументов в теле ошибки: зарегистрированные значения
#: операции сюда не приходят, но заголовки и ключеподобные строки скрываются всегда.
_STATIC_SCRUBBER = SecretScrubber()


def hidden_args(args: Iterable[str]) -> list[str]:
    """Аргументы для тела ошибки — без значений заголовков и ключей."""
    return _STATIC_SCRUBBER.hide_args(args)


__all__ = ["CASE_INSENSITIVE_MIN_LENGTH", "MASK", "MIN_LENGTH", "SecretScrubber", "hidden_args"]
