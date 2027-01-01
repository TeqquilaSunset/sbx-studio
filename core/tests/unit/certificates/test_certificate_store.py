"""Служба сертификатов библиотеки: список, использование, импорт, удаление."""

from __future__ import annotations

import base64
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

from sbx_studio.certificates.service import CertificateService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import certificate_file_name
from sbx_studio.sbx.models import (
    PortMapping,
    SandboxInfo,
    SandboxSummary,
    TemplateImage,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, Issue
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

NOW = datetime(2026, 12, 16, 12, 0, 0, tzinfo=UTC)


def _key() -> ec.EllipticCurvePrivateKey:
    return ec.generate_private_key(ec.SECP256R1())


def _certificate(
    common_name: str,
    *,
    issuer: x509.Name | None = None,
    signing_key: ec.EllipticCurvePrivateKey | None = None,
    ca: bool = True,
    not_before: datetime = NOW - timedelta(days=10),
    not_after: datetime = NOW + timedelta(days=300),
) -> x509.Certificate:
    key = _key()
    signer = signing_key or key
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])
    return (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer or subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(not_before)
        .not_valid_after(not_after)
        .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
        .sign(signer, hashes.SHA256())
    )


def _pem(certificate: x509.Certificate) -> str:
    return certificate.public_bytes(serialization.Encoding.PEM).decode("ascii")


def _der(certificate: x509.Certificate) -> bytes:
    return certificate.public_bytes(serialization.Encoding.DER)


def _setup(tmp_path: Path) -> tuple[CertificateService, LibraryService, OperationEngine]:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib", "Test library")
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "ops"),
        OperationHistory(tmp_path / "ops"),
        SecretScrubber(),
        cancel_grace=0.5,
    )
    service = CertificateService(engine=engine, library=library, client=None)
    return service, library, engine


def _error(action: Any) -> CodeError:
    try:
        action()
    except CodeError as error:
        return error
    raise AssertionError("expected CodeError")


def _write_yaml(library: LibraryService, relative: str, text: str) -> None:
    path = library.current().root / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def test_list_with_used_by_and_dates(tmp_path: Path) -> None:
    service, library, _ = _setup(tmp_path)
    soon = _certificate("Corp CA", not_after=NOW + timedelta(days=30))
    fresh = _certificate("Other CA")
    service.import_certificate("corp-ca", _pem(soon), now=NOW)
    service.import_certificate("other-ca", _pem(fresh), now=NOW)
    _write_yaml(
        library,
        "images/demo.yaml",
        "schema: 1\ntitle: Demo\nversion: '1.0.0'\nagent:\n  kind: shell\n"
        "certificates:\n  - corp-ca\n",
    )
    _write_yaml(
        library,
        "providers/corp.yaml",
        "schema: 1\ntitle: Corp\nendpoint: https://api.example.test/v1\n"
        "certificates:\n  - corp-ca\n",
    )

    views = {view.name: view for view in service.list_certificates(now=NOW)}

    assert sorted(views) == ["corp-ca", "other-ca"]
    corp = views["corp-ca"]
    assert corp.used_by.images == ["demo"]
    assert corp.used_by.providers == ["corp"]
    assert corp.expires_soon is True
    assert corp.expired is False
    assert corp.days_left == 30
    assert corp.chain[0].kind == "root"
    assert corp.problem is None
    other = views["other-ca"]
    assert other.used_by.images == []
    assert other.used_by.providers == []
    assert other.expires_soon is False


def test_import_pem_and_der_stored_as_pem(tmp_path: Path) -> None:
    service, library, _ = _setup(tmp_path)
    cert = _certificate("Imported CA")

    from_pem = service.import_certificate("from-pem", _pem(cert), now=NOW)
    assert from_pem.name == "from-pem"
    assert from_pem.pem.startswith("-----BEGIN CERTIFICATE-----")
    assert from_pem.chain[0].subject == "CN=Imported CA"

    der_text = _der(cert).decode("latin-1")
    from_der = service.import_certificate("from-der", der_text, now=NOW)
    assert from_der.chain[0].fingerprint == from_pem.chain[0].fingerprint

    b64 = base64.b64encode(_der(cert)).decode("ascii")
    from_b64 = service.import_certificate("from-b64", b64, now=NOW)
    assert from_b64.chain[0].fingerprint == from_pem.chain[0].fingerprint

    root = library.current().root / "certs"
    for name in ("from-pem", "from-der", "from-b64"):
        text = (root / f"{name}.pem").read_text(encoding="utf-8")
        assert "-----BEGIN CERTIFICATE-----" in text
    # DER-файл на диске — именно PEM, а не исходные байты 0x30.
    der_bytes = (root / "from-der.pem").read_bytes()
    assert der_bytes.startswith(b"#") and b"BEGIN CERTIFICATE" in der_bytes
    detail = service.read_certificate("from-der", now=NOW)
    assert detail.pem.startswith("-----BEGIN CERTIFICATE-----")


def test_import_invalid_name_and_existing(tmp_path: Path) -> None:
    service, _library, _ = _setup(tmp_path)
    cert = _certificate("CA")

    with pytest.raises(CodeError) as caught:
        service.import_certificate("bad_name", _pem(cert))
    assert caught.value.body.code == "certificate.id_invalid"
    assert caught.value.body.params == {"name": "bad_name"}

    service.import_certificate("ca", _pem(cert))
    with pytest.raises(CodeError) as caught:
        service.import_certificate("ca", _pem(cert))
    assert caught.value.body.code == "certificate.already_exists"
    assert caught.value.body.params == {"name": "ca"}


def test_import_private_key_blocked_and_file_not_created(tmp_path: Path) -> None:
    service, library, _ = _setup(tmp_path)
    marker = "SECRET-KEY-BODY-MARKER-777"
    content = "-----BEGIN PRIVATE KEY-----\n" + marker + "\n-----END PRIVATE KEY-----\n"
    with pytest.raises(CodeError) as caught:
        service.import_certificate("leak", content)
    assert caught.value.body.code == "certificate.private_key"
    assert caught.value.body.params == {"name": "leak"}
    assert marker not in caught.value.body.model_dump_json()
    assert marker not in str(caught.value)
    assert not (library.current().root / "certs" / "leak.pem").exists()
    assert service.list_certificates() == []

    pfx_key = _key()
    pfx_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "PFX CA")])
    pfx_cert = (
        x509.CertificateBuilder()
        .subject_name(pfx_name)
        .issuer_name(pfx_name)
        .public_key(pfx_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(NOW - timedelta(days=1))
        .not_valid_after(NOW + timedelta(days=30))
        .sign(pfx_key, hashes.SHA256())
    )
    pfx = pkcs12.serialize_key_and_certificates(
        b"pfx",
        pfx_key,
        pfx_cert,
        None,
        serialization.BestAvailableEncryption(b"password"),
    )
    with pytest.raises(CodeError) as caught:
        service.import_certificate("pfx", pfx.decode("latin-1"))
    assert caught.value.body.code == "certificate.private_key"
    assert not (library.current().root / "certs" / "pfx.pem").exists()


def test_import_unreadable(tmp_path: Path) -> None:
    service, library, _ = _setup(tmp_path)
    with pytest.raises(CodeError) as caught:
        service.import_certificate("junk", "this is not a certificate")
    assert caught.value.body.code == "certificate.unreadable"
    assert caught.value.body.params == {"name": "junk"}
    assert not (library.current().root / "certs" / "junk.pem").exists()


def test_read_missing_not_found(tmp_path: Path) -> None:
    service, _library, _ = _setup(tmp_path)
    with pytest.raises(CodeError) as caught:
        service.read_certificate("missing")
    assert caught.value.body.code == "certificate.not_found"
    assert caught.value.body.params == {"value": "missing"}


def test_delete_in_use_and_after_unlink(tmp_path: Path) -> None:
    service, library, _ = _setup(tmp_path)
    service.import_certificate("corp-ca", _pem(_certificate("Corp CA")))
    _write_yaml(
        library,
        "images/demo.yaml",
        "schema: 1\ntitle: Demo\nversion: '1.0.0'\nagent:\n  kind: shell\n"
        "certificates:\n  - corp-ca\n",
    )

    with pytest.raises(CodeError) as caught:
        service.delete_certificate("corp-ca")
    assert caught.value.body.code == "certificate.in_use"
    assert caught.value.body.params["name"] == "corp-ca"
    assert caught.value.body.params["usedBy"] == "image:demo"
    assert (library.current().root / "certs" / "corp-ca.pem").is_file()

    (library.current().root / "images" / "demo.yaml").unlink()
    service.delete_certificate("corp-ca")
    assert not (library.current().root / "certs" / "corp-ca.pem").exists()
    history = library.current().root / ".studio" / "history" / "certs" / "corp-ca.pem.1"
    assert history.is_file()
    with pytest.raises(CodeError) as caught:
        service.delete_certificate("corp-ca")
    assert caught.value.body.code == "certificate.not_found"


def test_write_certificate_history_failure_returns_warning_and_saves(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    service, library, _ = _setup(tmp_path)
    service.import_certificate("corp-ca", _pem(_certificate("First CA")), now=NOW)
    warnings: list[Issue] = []

    def failing_history(*args: object, **kwargs: object) -> None:
        raise PermissionError(13, "Access is denied")

    monkeypatch.setattr("sbx_studio.library.service.save_history", failing_history)
    with caplog.at_level(logging.WARNING, logger="sbx_studio.library.service"):
        library.current().write_certificate("corp-ca", b"new-cert-bytes", warnings=warnings)

    assert (library.current().root / "certs" / "corp-ca.pem").read_bytes() == b"new-cert-bytes"
    assert [issue.code for issue in warnings] == ["library.history_failed"]
    assert warnings[0].params == {"file": "certs/corp-ca.pem"}
    assert any("history write failed" in record.getMessage() for record in caplog.records)


def test_list_shows_junk_and_key_files_with_problem(tmp_path: Path) -> None:
    service, library, _ = _setup(tmp_path)
    service.import_certificate("good", _pem(_certificate("Good CA")), now=NOW)
    certs = library.current().root / "certs"
    (certs / "junk.pem").write_text("not a certificate", encoding="utf-8")
    marker = "KEY-FILE-MARKER-555"
    (certs / "leak.pem").write_text(
        f"-----BEGIN PRIVATE KEY-----\n{marker}\n-----END PRIVATE KEY-----\n",
        encoding="utf-8",
    )

    views = {view.name: view for view in service.list_certificates(now=NOW)}

    assert sorted(views) == ["good", "junk", "leak"]
    assert views["good"].problem is None
    assert views["junk"].problem is not None
    assert views["junk"].problem.code == "certificate.unreadable"
    assert views["junk"].chain == []
    assert views["junk"].first_not_before is None
    leak = views["leak"]
    assert leak.problem is not None
    assert leak.problem.code == "certificate.private_key"
    assert marker not in leak.model_dump_json()

    detail = service.read_certificate("leak", now=NOW)
    assert detail.problem is not None
    assert detail.problem.code == "certificate.private_key"
    assert detail.pem == ""
    assert marker not in detail.model_dump_json()


class _SandboxStub:
    """Минимальный клиент для списка сертификатов песочницы."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.templates: list[TemplateImage] = []
        self.cert_files: list[str] = []
        self.summaries: list[SandboxSummary] = []
        self.calls: list[str] = []

    def add(self, name: str, *, state: str = "running", image: str = "") -> None:
        self.infos[name] = SandboxInfo(name=name, agent="shell", state=state, image=image)

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        self.calls.append(f"inspect:{name}")
        info = self.infos.get(name)
        if info is None:
            raise SbxError(
                "sbx.command_failed",
                {"args": ["inspect", name], "exitCode": 1},
                "inspect failed",
                raw=f"error: sandbox '{name}' not found\n",
                exit_code=1,
            )
        return info.model_copy(deep=True)

    def list_all_templates(self, *, on_output: object = None) -> list[TemplateImage]:
        del on_output
        return list(self.templates)

    def list_certificate_files(self, sandbox: str, *, on_output: object = None) -> list[str]:
        del on_output
        self.calls.append(f"list_certificate_files:{sandbox}")
        return list(self.cert_files)

    def list_sandboxes(self, *, on_output: object = None) -> list[SandboxSummary]:
        del on_output
        return list(self.summaries)

    def list_ports(self, name: str, *, on_output: object = None) -> list[PortMapping]:
        del name, on_output
        return []

    def cancel_active(self) -> int:
        return 0

    def __getattr__(self, item: str) -> Any:
        raise AttributeError(item)


def test_sandbox_certificates_builtin_and_manual(tmp_path: Path) -> None:
    """Сертификаты песочницы: из образа и вручную (FR-CRT-07), ручной — до удаления (FR-CRT-09)."""
    library = LibraryService(SettingsStore(tmp_path / "settings.json"))
    library.create_library(tmp_path / "lib", "Test library")
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "ops"),
        OperationHistory(tmp_path / "ops"),
        SecretScrubber(),
    )
    stub = _SandboxStub()
    service = CertificateService(engine=engine, library=library, client=cast(SbxApi, stub))
    service.import_certificate("corp-ca", _pem(_certificate("Corp CA")), now=NOW)
    service.import_certificate("manual-cert", _pem(_certificate("Manual")), now=NOW)
    _write_yaml(
        library,
        "images/demo.yaml",
        "schema: 1\ntitle: Demo\nversion: '1.0.0'\nagent:\n  kind: shell\n"
        "certificates:\n  - corp-ca\n",
    )
    stub.add(
        "demo",
        state="running",
        image="docker.io/library/demo:1.0.0",
    )
    stub.templates = [
        TemplateImage(
            repository="docker.io/library/demo",
            tag="1.0.0",
            digest="sha256:abc",
        )
    ]
    stub.cert_files = [
        "proxy-ca.pem",
        certificate_file_name("manual-cert"),
        "sbx-studio-unknown.crt",
    ]

    result = service.sandbox_certificates("demo", now=NOW)

    assert [item.name for item in result.builtin] == ["corp-ca"]
    builtin = result.builtin[0]
    assert builtin.in_image is True
    assert builtin.temporary is False
    assert builtin.certificate is not None and builtin.certificate.name == "corp-ca"
    assert [item.name for item in result.manual] == ["manual-cert", "unknown"]
    manual = result.manual[0]
    assert manual.temporary is True
    assert manual.in_image is False
    assert manual.certificate is not None and manual.certificate.name == "manual-cert"
    assert result.manual[1].certificate is None
    assert result.installed_count == 3


def test_sandbox_certificates_stopped_does_not_exec(tmp_path: Path) -> None:
    library = LibraryService(SettingsStore(tmp_path / "settings.json"))
    library.create_library(tmp_path / "lib", "Test library")
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "ops"),
        OperationHistory(tmp_path / "ops"),
        SecretScrubber(),
    )
    stub = _SandboxStub()
    stub.add("demo", state="stopped")
    service = CertificateService(engine=engine, library=library, client=cast(SbxApi, stub))

    result = service.sandbox_certificates("demo", now=utcnow())

    assert result.manual == []
    assert result.installed_count == len(result.builtin)
    assert stub.calls == ["inspect:demo"]


def test_running_sandbox_certificate_states(tmp_path: Path) -> None:
    """Работающие песочницы: нужные сертификаты образов и файлы хранилища доверия."""
    library = LibraryService(SettingsStore(tmp_path / "settings.json"))
    library.create_library(tmp_path / "lib", "Test library")
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "ops"),
        OperationHistory(tmp_path / "ops"),
        SecretScrubber(),
    )
    _write_yaml(
        library,
        "images/demo.yaml",
        "schema: 1\ntitle: Demo\nversion: '1.0.0'\nagent:\n  kind: shell\n"
        "certificates:\n  - corp-ca\n  - internal-ca\n",
    )
    _write_yaml(
        library,
        "images/plain.yaml",
        "schema: 1\ntitle: Plain\nversion: '2.0.0'\nagent:\n  kind: shell\n",
    )
    stub = _SandboxStub()
    stub.add("demo", state="running", image="docker.io/library/demo:1.0.0")
    stub.add("plain", state="running", image="docker.io/library/plain:2.0.0")
    stub.add("old", state="stopped", image="docker.io/library/demo:1.0.0")
    stub.summaries = [
        SandboxSummary(name="demo", status="running", agent="shell"),
        SandboxSummary(name="plain", status="running", agent="shell"),
        SandboxSummary(name="old", status="stopped", agent="shell"),
    ]
    stub.templates = [
        TemplateImage(repository="docker.io/library/demo", tag="1.0.0", digest="sha256:demo"),
        TemplateImage(repository="docker.io/library/plain", tag="2.0.0", digest="sha256:plain"),
    ]
    stub.cert_files = [
        "corp-ca.crt",
        "sbx-studio-internal-ca.crt",
        "proxy-ca.pem",
        "sbx-studio-.crt",
    ]
    service = CertificateService(engine=engine, library=library, client=cast(SbxApi, stub))

    states = service.running_sandbox_certificate_states()

    assert len(states) == 1
    assert states[0].sandbox == "demo"
    assert states[0].required == ("corp-ca", "internal-ca")
    assert states[0].installed == ("corp-ca", "internal-ca")
    # Остановленная песочница и песочница без требуемых сертификатов не читаются.
    assert stub.calls == ["inspect:demo", "list_certificate_files:demo", "inspect:plain"]
