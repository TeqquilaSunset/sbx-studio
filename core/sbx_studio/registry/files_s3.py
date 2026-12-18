"""Подпись запросов S3 (AWS Signature Version 4, T-3.1.5, FR-REG-03).

Адресация — только path-style (`<endpoint>/<bucket>/<key>`), регион фиксирован
константой `S3_REGION` (`us-east-1`); виртуальный стиль `<bucket>.<endpoint>` и
выбор региона в версии 0.2 не поддерживаются. Подписываются переданные заголовки
и `host` вместе с `x-amz-content-sha256` и `x-amz-date`; тело запроса не
перечитывается — сумму SHA-256 передаёт вызывающий (для пустого тела —
`EMPTY_SHA256`).
"""

from __future__ import annotations

import hashlib
import hmac
from collections.abc import Mapping
from datetime import UTC, datetime
from urllib.parse import parse_qsl, quote

import httpx

S3_REGION = "us-east-1"
S3_SERVICE = "s3"
ALGORITHM = "AWS4-HMAC-SHA256"
#: Сумма SHA-256 пустого тела запроса (значение AWS для GET/HEAD/DELETE).
EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()


def _hmac_sha256(key: bytes, message: str) -> bytes:
    return hmac.new(key, message.encode("utf-8"), hashlib.sha256).digest()


def _canonical_query(query: str) -> str:
    """Каноническая строка запроса: пары отсортированы по закодированным ключу и значению."""
    if not query:
        return ""
    pairs = parse_qsl(query, keep_blank_values=True)
    encoded = sorted((quote(key, safe="-_.~"), quote(value, safe="-_.~")) for key, value in pairs)
    return "&".join(f"{key}={value}" for key, value in encoded)


def _canonical_headers(headers: Mapping[str, str]) -> tuple[str, str]:
    """Канонические заголовки (нижний регистр, пробелы сжаты) и список подписанных имён."""
    normalized = {
        str(name).strip().lower(): " ".join(str(value).strip().split())
        for name, value in headers.items()
    }
    names = sorted(normalized)
    block = "".join(f"{name}:{normalized[name]}\n" for name in names)
    return block, ";".join(names)


def sigv4_headers(
    method: str,
    url: str,
    headers: Mapping[str, str],
    *,
    payload_sha256: str,
    access_key: str,
    secret_key: str,
    region: str = S3_REGION,
    moment: datetime | None = None,
) -> dict[str, str]:
    """Заголовки подписи AWS SigV4: `x-amz-date`, `x-amz-content-sha256`, `Authorization`.

    `headers` — заголовки запроса, которые подписываются вместе с `host` и
    `x-amz-*` (например, `Range`, `Content-Type`, `Content-Length`). `moment`
    задаёт время подписи (в тестах — фиксированный вектор); без него берётся
    текущее время UTC.
    """
    now = moment if moment is not None else datetime.now(UTC)
    if now.tzinfo is None or now.utcoffset() is None:
        now = now.replace(tzinfo=UTC)
    else:
        now = now.astimezone(UTC)
    stamp = now.strftime("%Y%m%dT%H%M%SZ")
    date = now.strftime("%Y%m%d")

    parsed = httpx.URL(url)
    raw_path = parsed.raw_path.decode("ascii")
    path, _, query = raw_path.partition("?")
    canonical_uri = path or "/"
    canonical_query = _canonical_query(query)

    source = {str(name).strip().lower(): str(value) for name, value in headers.items()}
    source["host"] = parsed.netloc.decode("ascii")
    source["x-amz-content-sha256"] = payload_sha256
    source["x-amz-date"] = stamp
    canonical_headers_block, signed_headers = _canonical_headers(source)

    canonical_request = "\n".join(
        [
            method.upper(),
            canonical_uri,
            canonical_query,
            canonical_headers_block,
            signed_headers,
            payload_sha256,
        ]
    )
    scope = f"{date}/{region}/{S3_SERVICE}/aws4_request"
    string_to_sign = "\n".join(
        [
            ALGORITHM,
            stamp,
            scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ]
    )

    key = _hmac_sha256(("AWS4" + secret_key).encode("utf-8"), date)
    key = _hmac_sha256(key, region)
    key = _hmac_sha256(key, S3_SERVICE)
    key = _hmac_sha256(key, "aws4_request")
    signature = hmac.new(key, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()
    authorization = (
        f"{ALGORITHM} Credential={access_key}/{scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )
    return {
        "x-amz-date": stamp,
        "x-amz-content-sha256": payload_sha256,
        "Authorization": authorization,
    }


__all__ = [
    "ALGORITHM",
    "EMPTY_SHA256",
    "S3_REGION",
    "S3_SERVICE",
    "sigv4_headers",
]
