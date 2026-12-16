"""Проверка имени и TLS на хосте с подставными разрешителем и соединителем."""

from __future__ import annotations

import ssl
from datetime import UTC, datetime, timedelta

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from sbx_studio.certificates.host_probe import probe_certificate, resolve_host
from sbx_studio.certificates.parse import certificate_info
from sbx_studio.shared.models import format_utc

NOW = datetime(2026, 12, 16, 12, 0, 0, tzinfo=UTC)


def _certificate() -> tuple[x509.Certificate, bytes]:
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "ai.example.local")])
    issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Corp Root CA")])
    certificate = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(NOW - timedelta(days=1))
        .not_valid_after(NOW + timedelta(days=365))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    return certificate, certificate.public_bytes(serialization.Encoding.DER)


def _verify_error(
    code: int = 20, message: str = "unable to get local issuer certificate"
) -> ssl.SSLCertVerificationError:
    error = ssl.SSLCertVerificationError(1, message)
    error.verify_code = code
    error.verify_message = message
    return error


def test_resolve_host_limits_unique_addresses() -> None:
    result = resolve_host(
        "ai.example.local",
        resolver=lambda host: [
            "10.0.0.1",
            "10.0.0.1",
            "10.0.0.2",
            "10.0.0.3",
            "10.0.0.4",
            "10.0.0.5",
        ],
    )
    assert result == {
        "resolved": True,
        "addresses": ["10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4"],
    }


def test_resolve_host_errors() -> None:
    def failing(host: str) -> list[str]:
        raise OSError("Name or service not known")

    failed = resolve_host("ai.example.local", resolver=failing)
    assert failed["resolved"] is False
    assert "Name or service not known" in str(failed["error"])
    empty = resolve_host("ai.example.local", resolver=lambda host: [])
    assert empty == {"resolved": False, "error": "no addresses"}


def test_probe_certificate_trusted() -> None:
    certificate, der = _certificate()
    calls: list[tuple[str, int, float, bool]] = []

    def connector(host: str, port: int, timeout: float, verify: bool) -> bytes:
        calls.append((host, port, timeout, verify))
        return der

    detail = probe_certificate("ai.example.local", 443, timeout=3.0, connector=connector, now=NOW)

    info = certificate_info(certificate, now=NOW)
    assert calls == [("ai.example.local", 443, 3.0, True)]
    assert detail == {
        "ok": True,
        "trusted": True,
        "subject": "CN=ai.example.local",
        "issuer": "CN=Corp Root CA",
        "notAfter": format_utc(info.not_after),
        "fingerprint": info.fingerprint,
        "daysLeft": info.days_left,
    }


def test_probe_certificate_untrusted_reads_certificate_without_verification() -> None:
    certificate, der = _certificate()
    calls: list[bool] = []

    def connector(host: str, port: int, timeout: float, verify: bool) -> bytes:
        calls.append(verify)
        if verify:
            raise _verify_error(20)
        return der

    detail = probe_certificate("ai.example.local", 443, connector=connector, now=NOW)

    info = certificate_info(certificate, now=NOW)
    assert calls == [True, False]
    assert detail["ok"] is False
    assert detail["trusted"] is False
    assert detail["verifyCode"] == 20
    assert detail["message"] == "unable to get local issuer certificate"
    assert detail["subject"] == "CN=ai.example.local"
    assert detail["issuer"] == "CN=Corp Root CA"
    assert detail["notAfter"] == format_utc(info.not_after)
    assert detail["fingerprint"] == info.fingerprint
    assert detail["daysLeft"] == info.days_left


def test_probe_certificate_untrusted_without_readable_certificate() -> None:
    def connector(host: str, port: int, timeout: float, verify: bool) -> bytes:
        if verify:
            raise _verify_error(10, "certificate has expired")
        raise ConnectionRefusedError("refused")

    detail = probe_certificate("ai.example.local", 443, connector=connector, now=NOW)

    assert detail["ok"] is False
    assert detail["trusted"] is False
    assert detail["verifyCode"] == 10
    assert detail["subject"] is None
    assert detail["issuer"] is None
    assert detail["notAfter"] is None
    assert detail["fingerprint"] is None
    assert detail["daysLeft"] is None


def test_probe_certificate_connection_error() -> None:
    def connector(host: str, port: int, timeout: float, verify: bool) -> bytes:
        raise ConnectionRefusedError("connection refused")

    detail = probe_certificate("ai.example.local", 443, connector=connector, now=NOW)

    assert detail["ok"] is False
    assert detail["trusted"] is None
    assert str(detail["error"]).startswith("ConnectionRefusedError:")
    assert "connection refused" in str(detail["error"])
