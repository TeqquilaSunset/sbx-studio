"""Проверка адреса на хосте: имя и TLS-сертификат, только чтение (FR-CRT-08/11).

Разрешитель и соединитель передаются параметрами: так тесты подставляют
подделки и не выходят в сеть, а ядро не трогает хранилище сертификатов
операционной системы. Проверочное соединение использует системное хранилище
доверия как есть; при отказе сертификат читается вторым соединением без
проверки — только чтобы показать субъект, издателя и сроки.
"""

from __future__ import annotations

import socket
import ssl
from collections.abc import Sequence
from datetime import datetime
from typing import Protocol, cast

from pydantic import JsonValue

from sbx_studio.certificates.parse import load_certificate_bytes
from sbx_studio.shared.models import format_utc

#: Таймаут соединения с хостом по умолчанию, секунды.
HOST_PROBE_TIMEOUT_S = 10.0

#: Сколько адресов показывать в подробности шага.
MAX_ADDRESSES = 4


class Resolver(Protocol):
    """Разрешитель имени: список адресов или исключение."""

    def __call__(self, host: str) -> Sequence[str]: ...


class Connector(Protocol):
    """Соединитель TLS: DER сертификата сервера или исключение проверки/сети.

    ``verify=False`` — чтение сертификата без проверки, только для показа.
    """

    def __call__(self, host: str, port: int, timeout: float, verify: bool) -> bytes: ...


def resolve_host(
    host: str,
    *,
    resolver: Resolver | None = None,
    limit: int = MAX_ADDRESSES,
) -> dict[str, JsonValue]:
    """Разрешает имя на хосте: ``{resolved, addresses}`` или ``{resolved, error}``."""
    resolve = resolver if resolver is not None else _system_resolve
    try:
        addresses = list(resolve(host))
    except Exception as error:
        return {"resolved": False, "error": f"{type(error).__name__}: {error}"}
    unique: list[str] = []
    for address in addresses:
        text = str(address)
        if text and text not in unique:
            unique.append(text)
        if len(unique) >= max(limit, 1):
            break
    if not unique:
        return {"resolved": False, "error": "no addresses"}
    return {"resolved": True, "addresses": cast(JsonValue, unique)}


def probe_certificate(
    host: str,
    port: int,
    *,
    timeout: float = HOST_PROBE_TIMEOUT_S,
    connector: Connector | None = None,
    now: datetime | None = None,
) -> dict[str, JsonValue]:
    """Проверяет сертификат хоста системным доверием и читает его данные."""
    connect = connector if connector is not None else _system_connector
    try:
        der = connect(host, port, timeout, True)
    except ssl.SSLCertVerificationError as error:
        verify_code = _verify_code(error)
        message = _verify_message(error)
        fields = _read_unverified(connect, host, port, timeout, now)
        return {
            "ok": False,
            "trusted": False,
            "verifyCode": verify_code,
            "message": message,
            **fields,
        }
    except (OSError, TimeoutError, ValueError) as error:
        return {
            "ok": False,
            "trusted": None,
            "error": f"{type(error).__name__}: {error}",
        }
    try:
        fields = _certificate_fields(der, now)
    except (ValueError, TypeError) as error:
        return {
            "ok": False,
            "trusted": None,
            "error": f"{type(error).__name__}: {error}",
        }
    return {"ok": True, "trusted": True, **fields}


def _read_unverified(
    connect: Connector,
    host: str,
    port: int,
    timeout: float,
    now: datetime | None,
) -> dict[str, JsonValue]:
    """Второе соединение без проверки: данные сертификата или пустые поля."""
    try:
        der = connect(host, port, timeout, False)
        return _certificate_fields(der, now)
    except (OSError, TimeoutError, ValueError, TypeError, ssl.SSLError):
        return {
            "subject": None,
            "issuer": None,
            "notAfter": None,
            "fingerprint": None,
            "daysLeft": None,
        }


def _certificate_fields(der: bytes, now: datetime | None) -> dict[str, JsonValue]:
    parsed = load_certificate_bytes(der, now=now)
    if parsed.problem is not None or not parsed.chain:
        code = parsed.problem.code if parsed.problem else ""
        raise ValueError(f"certificate is not readable: {code}")
    info = parsed.chain[0]
    return {
        "subject": info.subject,
        "issuer": info.issuer,
        "notAfter": format_utc(info.not_after),
        "fingerprint": info.fingerprint,
        "daysLeft": info.days_left,
    }


def _verify_code(error: ssl.SSLCertVerificationError) -> int | None:
    value = getattr(error, "verify_code", None)
    return value if isinstance(value, int) else None


def _verify_message(error: ssl.SSLCertVerificationError) -> str:
    value = getattr(error, "verify_message", None)
    if isinstance(value, str) and value:
        return value
    reason = getattr(error, "reason", None)
    if isinstance(reason, str) and reason:
        return reason
    return str(error)


def _system_resolve(host: str) -> Sequence[str]:
    infos = socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)
    addresses: list[str] = []
    for info in infos:
        sockaddr = info[4]
        if isinstance(sockaddr, tuple) and sockaddr:
            addresses.append(str(sockaddr[0]))
    return addresses


def _system_connector(host: str, port: int, timeout: float, verify: bool) -> bytes:
    if verify:
        context = ssl.create_default_context()
    else:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
    # outbound: tls.probe — соединение с адресом провайдера для проверки TLS
    with (
        socket.create_connection((host, port), timeout=timeout) as raw,
        context.wrap_socket(raw, server_hostname=host) as tls,
    ):
        der = tls.getpeercert(binary_form=True)
    if not der:
        raise ValueError("peer certificate is empty")
    return der


__all__ = [
    "HOST_PROBE_TIMEOUT_S",
    "MAX_ADDRESSES",
    "Connector",
    "Resolver",
    "probe_certificate",
    "resolve_host",
]
