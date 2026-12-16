"""Разбор сертификатов: PEM и цепочка, DER и base64-DER, виды, сроки, ключи."""

from __future__ import annotations

import base64
from datetime import UTC, datetime, timedelta

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

from sbx_studio.certificates.parse import (
    load_certificate_bytes,
    parse_certificate_block,
)

NOW = datetime(2026, 12, 16, 12, 0, 0, tzinfo=UTC)


def _key() -> ec.EllipticCurvePrivateKey:
    return ec.generate_private_key(ec.SECP256R1())


def _name(common_name: str) -> x509.Name:
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])


def _certificate(
    subject: str,
    issuer: x509.Name,
    signing_key: ec.EllipticCurvePrivateKey,
    public_key: ec.EllipticCurvePublicKey,
    *,
    ca: bool,
    not_before: datetime = NOW - timedelta(days=30),
    not_after: datetime = NOW + timedelta(days=365),
) -> x509.Certificate:
    return (
        x509.CertificateBuilder()
        .subject_name(_name(subject))
        .issuer_name(issuer)
        .public_key(public_key)
        .serial_number(x509.random_serial_number())
        .not_valid_before(not_before)
        .not_valid_after(not_after)
        .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
        .sign(signing_key, hashes.SHA256())
    )


def _chain() -> tuple[x509.Certificate, x509.Certificate, x509.Certificate]:
    root_key = _key()
    root = _certificate(
        "Test Root CA",
        _name("Test Root CA"),
        root_key,
        root_key.public_key(),
        ca=True,
    )
    intermediate_key = _key()
    intermediate = _certificate(
        "Test Intermediate CA",
        root.subject,
        root_key,
        intermediate_key.public_key(),
        ca=True,
    )
    leaf_key = _key()
    leaf = _certificate(
        "leaf.test",
        intermediate.subject,
        intermediate_key,
        leaf_key.public_key(),
        ca=False,
        not_after=NOW + timedelta(days=90),
    )
    return root, intermediate, leaf


def _pem(certificate: x509.Certificate) -> bytes:
    return certificate.public_bytes(serialization.Encoding.PEM)


def _der(certificate: x509.Certificate) -> bytes:
    return certificate.public_bytes(serialization.Encoding.DER)


def test_parse_pem_single_and_chain() -> None:
    root, intermediate, leaf = _chain()

    single = load_certificate_bytes(_pem(leaf), name="leaf", now=NOW)
    assert single.problem is None
    assert [item.kind for item in single.chain] == ["leaf"]
    assert single.pem.startswith(b"-----BEGIN CERTIFICATE-----")
    assert single.chain[0].subject == "CN=leaf.test"
    assert single.chain[0].issuer == "CN=Test Intermediate CA"
    assert len(single.chain[0].fingerprint) == 64
    assert single.chain[0].serial == format(leaf.serial_number, "x")

    chain_bytes = _pem(leaf) + _pem(intermediate) + _pem(root)
    parsed = load_certificate_bytes(chain_bytes, name="chain", now=NOW)
    assert parsed.problem is None
    assert [item.kind for item in parsed.chain] == ["leaf", "intermediate", "root"]
    assert parsed.pem.count(b"BEGIN CERTIFICATE") == 3


def test_parse_der_and_base64_der() -> None:
    root, _intermediate, _leaf = _chain()
    der = _der(root)

    from_der = load_certificate_bytes(der, name="root-der", now=NOW)
    assert from_der.problem is None
    assert from_der.pem.startswith(b"-----BEGIN CERTIFICATE-----")
    assert from_der.chain[0].kind == "root"
    assert from_der.chain[0].fingerprint == parse_certificate_block(der, now=NOW).fingerprint

    encoded = base64.encodebytes(der)
    from_base64 = load_certificate_bytes(encoded, name="root-b64", now=NOW)
    assert from_base64.problem is None
    assert from_base64.chain[0].fingerprint == from_der.chain[0].fingerprint
    assert from_base64.pem == from_der.pem


def test_kinds_and_expiry_boundaries() -> None:
    root, intermediate, leaf = _chain()
    assert parse_certificate_block(_der(root), now=NOW).kind == "root"
    assert parse_certificate_block(_der(intermediate), now=NOW).kind == "intermediate"
    assert parse_certificate_block(_der(leaf), now=NOW).kind == "leaf"

    key = _key()
    soon = _certificate(
        "soon.test",
        _name("soon.test"),
        key,
        key.public_key(),
        ca=False,
        not_before=NOW - timedelta(days=1),
        not_after=NOW + timedelta(days=60),
    )
    info = load_certificate_bytes(_pem(soon), now=NOW).chain[0]
    assert info.days_left == 60
    assert info.expires_soon is True
    assert info.expired is False
    assert info.not_after.tzinfo is not None

    later = _certificate(
        "later.test",
        _name("later.test"),
        key,
        key.public_key(),
        ca=False,
        not_before=NOW - timedelta(days=1),
        not_after=NOW + timedelta(days=60, seconds=1),
    )
    later_info = load_certificate_bytes(_pem(later), now=NOW).chain[0]
    assert later_info.days_left == 60
    assert later_info.expires_soon is False

    expired = _certificate(
        "expired.test",
        _name("expired.test"),
        key,
        key.public_key(),
        ca=False,
        not_before=NOW - timedelta(days=10),
        not_after=NOW - timedelta(seconds=1),
    )
    expired_info = load_certificate_bytes(_pem(expired), now=NOW).chain[0]
    assert expired_info.days_left == -1
    assert expired_info.expired is True
    assert expired_info.expires_soon is False


def test_private_key_blocked_without_content() -> None:
    marker = "PRIVATE-KEY-MARKER-123456"
    for header in (b"PRIVATE KEY", b"ENCRYPTED PRIVATE KEY", b"RSA PRIVATE KEY"):
        data = (
            b"-----BEGIN "
            + header
            + b"-----\n"
            + marker.encode("ascii")
            + b"\n-----END "
            + header
            + b"-----\n"
        )
        parsed = load_certificate_bytes(data, name="leak")
        assert parsed.pem == b""
        assert parsed.chain == []
        assert parsed.problem is not None
        assert parsed.problem.code == "certificate.private_key"
        assert parsed.problem.params == {"name": "leak"}
        dumped = parsed.problem.model_dump_json()
        assert marker not in dumped
        assert marker not in str(parsed.problem)


def test_pkcs12_container_blocked_without_content() -> None:
    key = _key()
    cert = _certificate("pfx.test", _name("pfx.test"), key, key.public_key(), ca=True)
    pfx = pkcs12.serialize_key_and_certificates(
        b"test",
        key,
        cert,
        None,
        serialization.BestAvailableEncryption(b"password"),
    )
    marker = "PKCS12-MARKER"
    for data in (pfx, base64.encodebytes(pfx)):
        parsed = load_certificate_bytes(data, name="container")
        assert parsed.problem is not None
        assert parsed.problem.code == "certificate.private_key"
        assert parsed.problem.params == {"name": "container"}
        assert marker not in parsed.problem.model_dump_json()
        assert base64.b64encode(pfx[:24]).decode("ascii") not in parsed.problem.model_dump_json()


def test_garbage_is_unreadable() -> None:
    cases = [
        b"not a certificate at all",
        b"-----BEGIN CERTIFICATE-----\nnot base64 at all\n-----END CERTIFICATE-----\n",
        b"-----BEGIN CERTIFICATE-----\n",
        b"\x30\x82\x01\x00" + b"\x00" * 20,
    ]
    for data in cases:
        parsed = load_certificate_bytes(data, name="junk")
        assert parsed.problem is not None
        assert parsed.problem.code == "certificate.unreadable"
        assert parsed.problem.params == {"name": "junk"}
        assert parsed.pem == b""
        assert parsed.chain == []


def test_der_ending_with_whitespace_byte_is_not_truncated() -> None:
    """Последний байт подписи случаен: DER, кончающийся пробельным байтом, не режется."""
    whitespace = b" \t\n\r\x0b\x0c"
    target: bytes | None = None
    for _attempt in range(4000):
        key = _key()
        name = _name("Trailing")
        candidate = _der(_certificate("Trailing", name, key, key.public_key(), ca=True))
        if candidate[-1:] in whitespace:
            target = candidate
            break
    assert target is not None, "за 4000 сертификатов не встретился нужный последний байт"

    parsed = load_certificate_bytes(target, name="trailing", now=NOW)

    assert parsed.problem is None
    assert parsed.chain[0].subject == "CN=Trailing"
