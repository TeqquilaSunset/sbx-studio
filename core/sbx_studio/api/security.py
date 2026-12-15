"""Проверка каждого запроса и заголовки безопасности (раздел 10.4).

Порядок проверок — таблица 10.4.2: Host, Origin, cookie сеанса, заголовок
изменяющих запросов. CORS не включается. Рукопожатие WebSocket `/api/v1/events`
проверяет тот же промежуточный обработчик тем же порядком (Host, Origin,
cookie) до принятия соединения; отказ — HTTP-ответ с тем же телом ошибки, что
и для обычных запросов. Типы сеанса и аутентификатора — протоколы: тип
реализации живёт в корне композиции, api корень не импортирует.
"""

from __future__ import annotations

from datetime import datetime
from typing import Protocol
from urllib.parse import urlsplit

from fastapi import FastAPI
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from sbx_studio.api.errors import error_response
from sbx_studio.shared.problems import ErrorBody

SESSION_COOKIE = "sbx_studio_session"
STATE_HEADER = "X-Sbx-Studio"
STATE_HEADER_VALUE = "1"
BOOTSTRAP_HEADER = "X-Sbx-Studio-Bootstrap"

API_PREFIX = "/api"
# Обмен билета и выдача билета идут без cookie — их защищают билет и пропуск запуска.
TICKET_EXCHANGE_PATH = "/api/v1/auth/session"
TICKET_ISSUE_PATH = "/api/v1/auth/tickets"
# Остановку просит пусковая команда или оболочка по пропуску запуска — без сеанса (10.3.4).
SYSTEM_EXIT_PATH = "/api/v1/system/exit"
# Точки, защищённые пропуском запуска: вызывающий — не страница, у него нет ни cookie,
# ни заголовка состояния; нестандартный заголовок пропуска сам отсекает чужую страницу.
BOOTSTRAP_POSTS = frozenset({TICKET_ISSUE_PATH, SYSTEM_EXIT_PATH})

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost"})
STATE_CHANGING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})

SESSION_SCOPE_KEY = "sbx_session"


class SessionLike(Protocol):
    """Минимальный вид сеанса для api; реализация — в корне композиции."""

    token: str
    expires_at: datetime


class SessionAuthenticator(Protocol):
    """Проверка cookie сеанса с продлением при активности."""

    def authenticate(self, cookie_value: str | None) -> SessionLike | None: ...


class SecurityPolicy:
    """Пределы запросов, собранные на запуске с фактическим портом (10.4.3)."""

    def __init__(self, *, port: int, dev_origin: str | None = None) -> None:
        self.port = port
        self.csp = _csp_string(port)
        self.dev_origin = _origin_tuple(dev_origin) if dev_origin else None

    @property
    def security_headers(self) -> dict[str, str]:
        """Заголовки, ставящиеся на каждом ответе: политика, тип содержимого, referrer."""
        return {
            "Content-Security-Policy": self.csp,
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
        }

    def host_allowed(self, host_header: str) -> bool:
        """Заголовок Host — ровно `127.0.0.1:<порт>` или `localhost:<порт>`."""
        try:
            host, port = _host_tuple(host_header)
        except ValueError:
            return False
        if host in LOOPBACK_HOSTS and port == self.port:
            return True
        return self.dev_origin is not None and (host, port) == self.dev_origin[1:]

    def origin_allowed(self, origin_header: str) -> bool:
        """Заголовок Origin, если он есть, — тот же источник или источник разработки."""
        parts = _origin_tuple(origin_header)
        if parts is None:
            return False
        scheme, host, port = parts
        if scheme == "http" and host in LOOPBACK_HOSTS and port == self.port:
            return True
        return self.dev_origin is not None and parts == self.dev_origin


class SecurityMiddleware:
    """Промежуточный обработчик с проверками по порядку таблицы 10.4.2."""

    def __init__(self, app: ASGIApp, *, policy: SecurityPolicy, auth: SessionAuthenticator) -> None:
        self.app = app
        self.policy = policy
        self.auth = auth

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        scope_type = scope["type"]
        if scope_type == "websocket":
            # Рукопожатие проверяется до принятия соединения (10.4.2); отказа
            # клиент видит как HTTP-ответ с тем же телом ошибки.
            denial = self._check_websocket(scope)
            if denial is not None:
                status, body = denial
                await error_response(status, body, self.policy.security_headers)(
                    scope, receive, send
                )
                return
            await self.app(scope, receive, send)
            return
        if scope_type != "http":
            await self.app(scope, receive, send)
            return
        denial = self._check(scope)
        if denial is not None:
            status, body = denial
            await error_response(status, body, self.policy.security_headers)(scope, receive, send)
            return
        await self.app(scope, receive, self._add_security_headers(send))

    def _check_websocket(self, scope: Scope) -> tuple[int, ErrorBody] | None:
        """Проверки рукопожатия WebSocket: тот же порядок, что у HTTP (таблица 10.4.2).

        API-путь без cookie сеанса — 401; соединение не принимается, подписка
        не открывается, сеанс кладётся в scope для обработчика.
        """
        path = scope["path"]
        if not cookie_required(path, "GET"):
            return None
        headers = _header_map(scope)

        host = headers.get("host", "")
        if not self.policy.host_allowed(host):
            return 421, ErrorBody(
                code="auth.host_not_allowed",
                technical=f"host header {host!r} does not match the listening host",
            )

        origin = headers.get("origin")
        if origin is not None and not self.policy.origin_allowed(origin):
            return 403, ErrorBody(
                code="auth.origin_not_allowed",
                technical=f"origin {origin!r} is not allowed",
            )

        session = self.auth.authenticate(cookie_value(scope["headers"], SESSION_COOKIE))
        if session is None:
            return 401, ErrorBody(code="auth.required", technical="session cookie missing")
        scope.setdefault("state", {})[SESSION_SCOPE_KEY] = session
        return None

    def _check(self, scope: Scope) -> tuple[int, ErrorBody] | None:
        # Порядок отказов фиксирован таблицей 10.4.2: Host, Origin, cookie, заголовок.
        method = scope["method"].upper()
        path = scope["path"]
        bootstrap_post = method == "POST" and path in BOOTSTRAP_POSTS
        headers = _header_map(scope)

        host = headers.get("host", "")
        if not self.policy.host_allowed(host):
            return 421, ErrorBody(
                code="auth.host_not_allowed",
                technical=f"host header {host!r} does not match the listening host",
            )

        origin = headers.get("origin")
        if origin is not None and not self.policy.origin_allowed(origin):
            return 403, ErrorBody(
                code="auth.origin_not_allowed",
                technical=f"origin {origin!r} is not allowed",
            )

        if cookie_required(path, method):
            session = self.auth.authenticate(cookie_value(scope["headers"], SESSION_COOKIE))
            if session is None:
                return 401, ErrorBody(code="auth.required", technical="session cookie missing")
            # Сеанс доступен обработчикам через request.state (api/deps.py).
            scope.setdefault("state", {})[SESSION_SCOPE_KEY] = session

        state_header_expected = method in STATE_CHANGING_METHODS and not bootstrap_post
        if state_header_expected and headers.get("x-sbx-studio") != STATE_HEADER_VALUE:
            return 403, ErrorBody(
                code="auth.state_header_required",
                technical=f"{method} requires the {STATE_HEADER}: {STATE_HEADER_VALUE} header",
            )
        return None

    def _add_security_headers(self, send: Send) -> Send:
        async def wrapped(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                for name, value in self.policy.security_headers.items():
                    headers.append((name.encode("latin-1"), value.encode("latin-1")))
                message = {**message, "headers": headers}
            await send(message)

        return wrapped


def install_security_middleware(
    app: FastAPI, *, policy: SecurityPolicy, auth: SessionAuthenticator
) -> None:
    """Подключает промежуточный обработчик к каркасу; вызывает корень композиции."""
    app.add_middleware(SecurityMiddleware, policy=policy, auth=auth)


def _header_map(scope: Scope) -> dict[str, str]:
    """Заголовки запроса как словарь в нижнем регистре (для проверок политики)."""
    return {
        key.decode("latin-1").lower(): value.decode("latin-1") for key, value in scope["headers"]
    }


def cookie_required(path: str, method: str) -> bool:
    """Cookie нужна API-путям, кроме обмена и выдачи билета и остановки по пропуску.

    Исключение касается только POST: GET того же пути `/api/v1/auth/session`
    отдаёт сведения о сеансе и требует cookie (таблица 10.4.2).
    """
    if not (path == API_PREFIX or path.startswith(API_PREFIX + "/")):
        return False
    return not (method == "POST" and path in BOOTSTRAP_POSTS | {TICKET_EXCHANGE_PATH})


def cookie_value(headers: list[tuple[bytes, bytes]], name: str) -> str | None:
    """Значение cookie из заголовков запроса; нескольких заголовков Cookie хватает."""
    for key, raw in headers:
        if key.decode("latin-1").lower() != "cookie":
            continue
        for part in raw.decode("latin-1").split(";"):
            key_part, _, value_part = part.strip().partition("=")
            if key_part == name:
                return value_part
    return None


def _host_tuple(value: str) -> tuple[str, int]:
    # "127.0.0.1:8123", "localhost", "[::1]:80"; порт по умолчанию — 80.
    value = value.strip()
    if value.startswith("["):
        inside, _, rest = value[1:].partition("]")
        port_part = rest[1:] if rest.startswith(":") else ""
    else:
        inside, sep, port_part = value.partition(":")
        if not sep:
            port_part = ""
    if not inside:
        raise ValueError("empty host")
    return inside.lower(), int(port_part) if port_part else 80


def _origin_tuple(value: str) -> tuple[str, str, int] | None:
    # Источник как тройка (схема, хост, порт); `None` — не похож на источник.
    parts = urlsplit(value.strip())
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    default_port = 80 if parts.scheme == "http" else 443
    return parts.scheme, parts.hostname.lower(), parts.port or default_port


def _csp_string(port: int) -> str:
    """Политика безопасности содержимого с фактическим портом (раздел 10.4.3)."""
    return (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data:; font-src 'self'; "
        f"connect-src 'self' ws://127.0.0.1:{port} ws://localhost:{port}; "
        "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
    )
