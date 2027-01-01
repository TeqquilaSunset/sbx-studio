"""Порты «Доктора»: данные, которые приходят из других слайсов или пакетов.

Проверки, чей источник ещё не готов, получают порт равным ``None`` и остаются
в отчёте строкой ``unknown`` — реализация подключается параметром сборки
(``diagnostics_part``), не правкой проверки.
"""

from __future__ import annotations

from typing import Protocol

from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.text import Localized


class BuilderStatus(CamelModel):
    """Состояние сборщика китов; заполняет пакет сборки (другой слайс).

    ``error`` — причина недоступности кодом сообщения, если сборщик ответил
    ошибкой; ``driver`` — драйвер сборки, как его называет сам ``sbx``.
    """

    name: str = ""
    exists: bool = False
    running: bool = False
    driver: str | None = None
    error: Localized | None = None


class BuilderStatusProvider(Protocol):
    """Источник состояния сборщика; недоступен — ``None`` без исключения."""

    def builder_status(self) -> BuilderStatus | None: ...


class ServerPasswordProvider(Protocol):
    """Источник проверки ``server-password`` «Доктора» (T-3.14.19).

    ``stored`` — есть ли сохранённый приложением пароль сервера для песочницы;
    ``None`` — хранилище учётных данных не ответило. ``profile_for`` —
    идентификатор профиля запуска этой песочницы для перехода к форме пароля
    (``None`` — профиля нет).
    """

    def stored(self, sandbox: str) -> bool | None: ...

    def profile_for(self, sandbox: str) -> str | None: ...


__all__ = ["BuilderStatus", "BuilderStatusProvider", "ServerPasswordProvider"]
