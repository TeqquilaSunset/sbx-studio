"""Разбор сертификатов: PEM, DER, base64-DER и защита от закрытых ключей.

FR-CRT-02, FR-CRT-03, FR-CRT-10, NFR-SEC-14. Сертификат читается
``cryptography.x509``; PEM приводится к каноническому виду, DER — к PEM.
Закрытые ключи (PEM-блоки ``*PRIVATE KEY``) и контейнеры PKCS#12 не
принимаются: возвращается проблема ``certificate.private_key`` с именем файла,
содержимое блока в текст ошибки не попадает. Недостроенный или чужой формат —
``certificate.unreadable``.
"""

from __future__ import annotations

import base64
import binascii
import re
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization

from sbx_studio.certificates.models import CertificateKind, CertInfo
from sbx_studio.shared.problems import Issue

#: Предупреждение об истечении: 60 дней и меньше (FR-CRT-04).
EXPIRING_SOON_DAYS = 60

_PEM_CERT_RE = re.compile(r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----", re.DOTALL)
_PEM_CERT_BEGIN = b"-----BEGIN CERTIFICATE-----"
_PEM_PRIVATE_KEY_RE = re.compile(rb"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")
_PEM_PKCS12_RE = re.compile(rb"-----BEGIN PKCS12-----")
_BASE64_TEXT_RE = re.compile(rb"^[A-Za-z0-9+/=\s]+$")

#: OID id-data (1.2.840.113549.1.7.1) в DER — contentType для authSafe в PFX.
_PKCS12_DATA_OID = bytes.fromhex("2a864886f70d010701")


@dataclass
class ParsedCertificate:
    """Итог разбора содержимого сертификата: PEM, цепочка и проблема."""

    pem: bytes = b""
    chain: list[CertInfo] = field(default_factory=list)
    problem: Issue | None = None


def parse_certificate_block(der: bytes, *, now: datetime | None = None) -> CertInfo:
    """Разбирает один сертификат в DER и возвращает его данные (сроки — UTC)."""
    certificate = x509.load_der_x509_certificate(der)
    return certificate_info(certificate, now=_utc_now(now))


def certificate_info(certificate: x509.Certificate, *, now: datetime | None = None) -> CertInfo:
    """Данные загруженного сертификата; ``kind`` — по BasicConstraints (FR-CRT-02)."""
    moment = _utc_now(now)
    not_before = certificate.not_valid_before_utc.astimezone(UTC)
    not_after = certificate.not_valid_after_utc.astimezone(UTC)
    remaining = not_after - moment
    expired = remaining <= timedelta(0)
    expires_soon = not expired and remaining <= timedelta(days=EXPIRING_SOON_DAYS)
    return CertInfo(
        subject=certificate.subject.rfc4514_string(),
        issuer=certificate.issuer.rfc4514_string(),
        not_before=not_before,
        not_after=not_after,
        fingerprint=certificate.fingerprint(hashes.SHA256()).hex(),
        kind=_certificate_kind(certificate),
        serial=format(certificate.serial_number, "x"),
        days_left=remaining.days,
        expires_soon=expires_soon,
        expired=expired,
    )


def load_certificate_bytes(
    data: bytes, *, name: str = "", now: datetime | None = None
) -> ParsedCertificate:
    """Разбирает содержимое сертификата: PEM (один или цепочка), DER или base64-DER.

    Закрытый ключ или PKCS#12 — проблема ``certificate.private_key``;
    недостроенный или чужой формат — ``certificate.unreadable``. Имя файла
    попадает в параметр ``name`` проблемы, содержимое — никуда. ``now`` —
    момент расчёта сроков (для тестов; по умолчанию текущее время UTC).
    """
    # Секретный материал проверяется раньше формата: ключ не должен утечь ни
    # в текст ошибки, ни в разобранную цепочку.
    if detect_secret_material(data) is not None:
        return ParsedCertificate(problem=_problem("certificate.private_key", name))

    pem_blocks = _PEM_CERT_RE.findall(data.decode("latin-1"))
    if pem_blocks or _PEM_CERT_BEGIN in data:
        if not pem_blocks:
            return ParsedCertificate(problem=_problem("certificate.unreadable", name))
        return _parse_pem_blocks(pem_blocks, name, now)

    der = _der_bytes(data)
    if der is None:
        return ParsedCertificate(problem=_problem("certificate.unreadable", name))
    try:
        certificate = x509.load_der_x509_certificate(der)
    except (ValueError, TypeError):
        return ParsedCertificate(problem=_problem("certificate.unreadable", name))
    return ParsedCertificate(
        pem=certificate.public_bytes(serialization.Encoding.PEM),
        chain=[certificate_info(certificate, now=now)],
    )


def detect_secret_material(data: bytes) -> str | None:
    """Ищет закрытый ключ или PKCS#12: ``private_key``, ``pkcs12`` или ``None``.

    Содержимое не возвращается и не логируется — только признак типа.
    """
    if _PEM_PRIVATE_KEY_RE.search(data):
        return "private_key"
    if _PEM_PKCS12_RE.search(data):
        return "pkcs12"
    if _looks_like_pkcs12(data):
        return "pkcs12"
    if _BASE64_TEXT_RE.fullmatch(data.strip() or b"\x00"):
        decoded = _decode_base64(data)
        if decoded is not None and _looks_like_pkcs12(decoded):
            return "pkcs12"
    return None


def _parse_pem_blocks(blocks: list[str], name: str, now: datetime | None) -> ParsedCertificate:
    certificates: list[x509.Certificate] = []
    for block in blocks:
        try:
            certificates.append(x509.load_pem_x509_certificate(block.encode("ascii")))
        except (ValueError, TypeError):
            return ParsedCertificate(problem=_problem("certificate.unreadable", name))
    result = ParsedCertificate()
    for certificate in certificates:
        result.pem += certificate.public_bytes(serialization.Encoding.PEM)
        result.chain.append(certificate_info(certificate, now=now))
    return result


def _der_bytes(data: bytes) -> bytes | None:
    """DER напрямую (начинается с 0x30) или в виде base64-текста.

    Бинарный DER не обрезается по краям: последний байт подписи случаен и
    примерно в 2 % случаев совпадает с пробельным (0x20, 0x0a, 0x0d...);
    ``strip`` отрезал бы его, и сертификат не разбирался.
    """
    if data.startswith(b"\x30"):
        return data
    stripped = data.strip()
    if not stripped or _BASE64_TEXT_RE.fullmatch(stripped) is None:
        return None
    decoded = _decode_base64(stripped)
    if decoded is None or not decoded.startswith(b"\x30"):
        return None
    return decoded


def _decode_base64(data: bytes) -> bytes | None:
    compact = b"".join(data.split())
    try:
        return base64.b64decode(compact, validate=True)
    except (binascii.Error, ValueError):
        return None


def _looks_like_pkcs12(data: bytes) -> bool:
    """PFX по DER: SEQUENCE { INTEGER 3, SEQUENCE { OID id-data … } }."""
    outer = _read_tlv(data, 0)
    if outer is None or outer[0] != 0x30:
        return False
    inner = outer[1]
    version = _read_tlv(inner, 0)
    if version is None or version[0] != 0x02 or version[1] != b"\x03":
        return False
    auth_safe = _read_tlv(inner, version[2])
    if auth_safe is None or auth_safe[0] != 0x30:
        return False
    content_type = _read_tlv(auth_safe[1], 0)
    return (
        content_type is not None and content_type[0] == 0x06 and content_type[1] == _PKCS12_DATA_OID
    )


def _read_tlv(data: bytes, offset: int) -> tuple[int, bytes, int] | None:
    """Читает один ASN.1 TLV: (тег, значение, смещение после значения) или None."""
    if offset >= len(data):
        return None
    tag = data[offset]
    offset += 1
    if offset >= len(data):
        return None
    length = data[offset]
    offset += 1
    if length & 0x80:
        count = length & 0x7F
        if count == 0 or count > 4 or offset + count > len(data):
            return None
        length = int.from_bytes(data[offset : offset + count], "big")
        offset += count
    if offset + length > len(data):
        return None
    return tag, data[offset : offset + length], offset + length


def _certificate_kind(certificate: x509.Certificate) -> CertificateKind:
    ca = False
    try:
        constraints = certificate.extensions.get_extension_for_class(x509.BasicConstraints)
    except x509.ExtensionNotFound:
        ca = False
    else:
        ca = bool(constraints.value.ca)
    if not ca:
        return "leaf"
    if certificate.subject == certificate.issuer:
        return "root"
    return "intermediate"


def _problem(code: str, name: str) -> Issue:
    return Issue(code=code, params={"name": name})


def _utc_now(now: datetime | None) -> datetime:
    if now is None:
        return datetime.now(UTC)
    if now.tzinfo is None:
        return now.replace(tzinfo=UTC)
    return now.astimezone(UTC)


__all__ = [
    "EXPIRING_SOON_DAYS",
    "ParsedCertificate",
    "certificate_info",
    "detect_secret_material",
    "load_certificate_bytes",
    "parse_certificate_block",
]
