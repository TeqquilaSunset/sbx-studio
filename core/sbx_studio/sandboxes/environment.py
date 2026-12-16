"""Переменные создания песочницы: исключения прокси для адреса привязки.

``sbx`` задаёт в песочнице свои исключения прокси, но без адреса привязки
``0.0.0.0``. Хук автостарта сервера агента опрашивает сервер через ``curl``:
без исключения запрос уходит в прокси и оболочка ждёт (подводный камень 6
справки `07`, проверки CH-08 и CH-09). Значения, заданные при создании
явно, переживают остановку и запуск песочницы (CH-16).
"""

from __future__ import annotations

from collections.abc import Mapping

#: Исключения прокси по умолчанию плюс адрес привязки сервера агента.
DEFAULT_NO_PROXY = "localhost,127.0.0.1,::1,gateway.docker.internal,0.0.0.0"


def with_proxy_exceptions(env: Mapping[str, str]) -> dict[str, str]:
    """Переменные создания с ``NO_PROXY`` и ``no_proxy`` по умолчанию.

    Значения пользователя не перекрываются: оба списка заданы явно - уходят
    как есть, задан один - второй дополняется тем же значением.
    """
    result = dict(env)
    no_proxy = result.get("NO_PROXY") or result.get("no_proxy") or DEFAULT_NO_PROXY
    result.setdefault("NO_PROXY", no_proxy)
    result.setdefault("no_proxy", no_proxy)
    return result


__all__ = ["DEFAULT_NO_PROXY", "with_proxy_exceptions"]
