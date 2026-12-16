"""Проверки сертификатов: свежий, истекающий, истёкший, ключ, DER.

Сертификаты генерируются средствами ``cryptography``: даты считаются от
переданного ``now``, поэтому тесты герметичны.
"""

from __future__ import annotations

import datetime
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

from sbx_studio.diagnostics.certs_check import (
    inspect_certificates,
    names_by_status,
    worst_status,
)

NOW = datetime.datetime(2026, 12, 15, 12, 0, 0, tzinfo=datetime.UTC)


def _cert_pem(days_valid: int) -> str:
    """Самоподписанный сертификат: срок истекает через ``days_valid`` от NOW."""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "doctor-test")])
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(NOW - datetime.timedelta(days=2 - min(0, days_valid)))
        .not_valid_after(NOW + datetime.timedelta(days=days_valid))
        .sign(key, hashes.SHA256())
    )
    return certificate.public_bytes(serialization.Encoding.PEM).decode("ascii")


def _write(directory: Path, name: str, text: str) -> Path:
    path = directory / name
    path.write_text(text, encoding="utf-8", newline="\n")
    return path


def test_empty_directory_is_ok(tmp_path: Path) -> None:
    assert inspect_certificates(tmp_path / "certs", now=NOW) == []


def test_fresh_certificate_is_ok(tmp_path: Path) -> None:
    _write(tmp_path, "fresh.pem", _cert_pem(200))
    findings = inspect_certificates(tmp_path, now=NOW)
    assert [finding.status for finding in findings] == ["ok"]
    assert findings[0].code == "cert.ok"
    assert worst_status(findings) == "ok"


def test_expiring_soon_warns(tmp_path: Path) -> None:
    _write(tmp_path, "soon.pem", _cert_pem(30))
    findings = inspect_certificates(tmp_path, now=NOW)
    assert findings[0].status == "warn"
    assert findings[0].code == "cert.expiring_soon"
    assert findings[0].days_left == 30
    assert worst_status(findings) == "warn"


def test_expired_fails(tmp_path: Path) -> None:
    _write(tmp_path, "old.pem", _cert_pem(-5))
    findings = inspect_certificates(tmp_path, now=NOW)
    assert findings[0].status == "fail"
    assert findings[0].code == "cert.expired"
    assert findings[0].days_left is not None and findings[0].days_left < 0
    assert worst_status(findings) == "fail"


def test_private_key_fails(tmp_path: Path) -> None:
    marker = "DOCTOR-KEY-MARKER-456"
    _write(
        tmp_path,
        "leak.pem",
        f"-----BEGIN RSA PRIVATE KEY-----\n{marker}\n-----END RSA PRIVATE KEY-----\n",
    )
    findings = inspect_certificates(tmp_path, now=NOW)
    assert findings[0].status == "fail"
    assert findings[0].code == "certificate.private_key"
    assert marker not in str(findings[0])


def test_pkcs12_fails_with_private_key_code(tmp_path: Path) -> None:
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "doctor-pfx")])
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(NOW - datetime.timedelta(days=1))
        .not_valid_after(NOW + datetime.timedelta(days=30))
        .sign(key, hashes.SHA256())
    )
    pfx = pkcs12.serialize_key_and_certificates(
        b"leak",
        key,
        certificate,
        None,
        serialization.BestAvailableEncryption(b"password"),
    )
    (tmp_path / "container.pem").write_bytes(pfx)
    findings = inspect_certificates(tmp_path, now=NOW)
    assert findings[0].status == "fail"
    assert findings[0].code == "certificate.private_key"
    assert findings[0].params == {}


def test_der_instead_of_pem_fails(tmp_path: Path) -> None:
    _write(tmp_path, "der.pem", "\x30\x82\x03\x10 binary junk")
    findings = inspect_certificates(tmp_path, now=NOW)
    assert findings[0].status == "fail"
    assert findings[0].code == "cert.not_pem"


def test_broken_pem_body_fails(tmp_path: Path) -> None:
    _write(
        tmp_path,
        "broken.pem",
        "-----BEGIN CERTIFICATE-----\nnot base64 at all\n-----END CERTIFICATE-----\n",
    )
    findings = inspect_certificates(tmp_path, now=NOW)
    assert findings[0].status == "fail"
    assert findings[0].code == "cert.parse_failed"


def test_worst_file_decides_for_chain(tmp_path: Path) -> None:
    _write(tmp_path, "chain.pem", _cert_pem(400) + _cert_pem(45))
    findings = inspect_certificates(tmp_path, now=NOW)
    assert len(findings) == 1
    assert findings[0].status == "warn"
    assert worst_status(findings) == "warn"


def test_names_by_status_filters(tmp_path: Path) -> None:
    _write(tmp_path, "a-ok.pem", _cert_pem(300))
    _write(tmp_path, "b-old.pem", _cert_pem(-1))
    findings = inspect_certificates(tmp_path, now=NOW)
    assert names_by_status(findings, "fail") == ["b-old.pem"]
    assert names_by_status(findings, "ok") == ["a-ok.pem"]
