"""Применение списка обхода прокси из настроек к HTTP-клиенту ядра (T-3.14.17).

Настройка `Settings.proxyBypass` (5.4) задаёт внутренние адреса, которые идут
мимо системного прокси для запросов самого приложения (проверка соединения
хранилищ, каталог, проверка TLS провайдера и т. п.). Значение действует для
всех клиентов, созданных `platform.http.create_client`; при старте ядра и на
каждое успешное обновление настроек список передаётся в
`configure_proxy_bypass`.
"""

from __future__ import annotations

import logging

from sbx_studio.platform.http import configure_proxy_bypass
from sbx_studio.store.settings import Settings, SettingsStore

_logger = logging.getLogger(__name__)


def apply_proxy_bypass(settings: Settings) -> None:
    """Передаёт список обхода прокси из настроек в HTTP-клиент ядра."""
    try:
        configure_proxy_bypass(settings.proxy_bypass)
    except Exception:
        # Сбой применения не должен ронять обновление уже сохранённых настроек.
        _logger.exception("applying proxy bypass settings failed")


def listen_proxy_bypass(store: SettingsStore) -> None:
    """Применяет текущее значение и подписывается на успешные обновления."""
    apply_proxy_bypass(store.data)
    store.add_listener(apply_proxy_bypass)


__all__ = ["apply_proxy_bypass", "listen_proxy_bypass"]
