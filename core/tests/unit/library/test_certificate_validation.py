"""Проверка библиотеки: закрытые ключи и PKCS#12 в ``certs/`` — ошибка (FR-CRT-10)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

from sbx_studio.library.validate import validate_library

NOW = datetime(2026, 12, 16, 12, 0, 0, tzinfo=UTC)


def _library_root(tmp_path: Path) -> Path:
    root = tmp_path / "lib"
    (root / "certs").mkdir(parents=True)
    (root / "library.yaml").write_text("schema: 1\ntitle: Test\n", encoding="utf-8")
    return root


def _certificate() -> tuple[x509.Certificate, ec.EllipticCurvePrivateKey]:
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Test CA")])
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(NOW - timedelta(days=1))
        .not_valid_after(NOW + timedelta(days=365))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    return certificate, key


def test_private_key_in_certs_fails_validation_without_content(tmp_path: Path) -> None:
    root = _library_root(tmp_path)
    marker = "VALIDATION-KEY-MARKER-321"
    (root / "certs" / "leak.pem").write_text(
        f"-----BEGIN PRIVATE KEY-----\n{marker}\n-----END PRIVATE KEY-----\n",
        encoding="utf-8",
    )

    result = validate_library(root)

    assert not result.ok
    matching = [issue for issue in result.issues if issue.code == "certificate.private_key"]
    assert len(matching) == 1
    issue = matching[0]
    assert issue.file == "certs/leak.pem"
    assert issue.params == {"name": "leak"}
    dumped = " ".join(item.model_dump_json() for item in result.issues)
    assert marker not in dumped


def test_pkcs12_in_certs_fails_validation_without_content(tmp_path: Path) -> None:
    root = _library_root(tmp_path)
    certificate, key = _certificate()
    pfx = pkcs12.serialize_key_and_certificates(
        b"leak",
        key,
        certificate,
        None,
        serialization.BestAvailableEncryption(b"password"),
    )
    (root / "certs" / "container.pem").write_bytes(pfx)

    result = validate_library(root)

    assert not result.ok
    matching = [issue for issue in result.issues if issue.code == "certificate.private_key"]
    assert len(matching) == 1
    assert matching[0].file == "certs/container.pem"
    assert matching[0].params == {"name": "container"}
    dumped = " ".join(item.model_dump_json() for item in result.issues)
    assert pfx[:24].hex() not in dumped


def test_valid_certificate_passes_validation(tmp_path: Path) -> None:
    root = _library_root(tmp_path)
    certificate, _key = _certificate()
    (root / "certs" / "corp-ca.pem").write_bytes(
        certificate.public_bytes(serialization.Encoding.PEM)
    )
    (root / "images" / "demo.yaml").parent.mkdir(parents=True)
    (root / "images" / "demo.yaml").write_text(
        "schema: 1\ntitle: Demo\nversion: '1.0.0'\nagent:\n  kind: shell\n"
        "certificates:\n  - corp-ca\n",
        encoding="utf-8",
    )

    result = validate_library(root)

    assert result.ok, [issue.code for issue in result.issues]
