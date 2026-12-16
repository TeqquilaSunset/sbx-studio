"""FR-CRT-11: ядро не изменяет хранилище сертификатов операционной системы."""

from __future__ import annotations

import ssl
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from sbx_studio.certificates.service import CertificateService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import SandboxCommandResult
from sbx_studio.sbx.models import PolicyRule, PolicyRules, SandboxInfo
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

REPO_ROOT = Path(__file__).resolve().parents[4]
CERTIFICATES_PACKAGE = REPO_ROOT / "core" / "sbx_studio" / "certificates"

FORBIDDEN_NAMES = (
    "subprocess",
    "os.system",
    "certutil",
    "load_cert_chain",
    "load_verify_locations",
)


def test_certificates_sources_do_not_modify_os_trust_store() -> None:
    files = sorted(CERTIFICATES_PACKAGE.glob("*.py"))
    assert files, "исходники пакета certificates не найдены"
    hits: list[str] = []
    for path in files:
        text = path.read_text(encoding="utf-8").lower()
        for name in FORBIDDEN_NAMES:
            if name in text:
                hits.append(f"{path.name}: {name}")
    assert hits == [], "в пакете certificates появились запрещённые вызовы:\n" + "\n".join(hits)


def _certificate() -> tuple[x509.Certificate, bytes]:
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "ai.example.local")])
    issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Corp Root CA")])
    now = datetime(2026, 12, 16, 12, 0, 0, tzinfo=UTC)
    certificate = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=365))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    return certificate, certificate.public_bytes(serialization.Encoding.DER)


class FakeTrustStoreInstaller:
    """Подделка установщика в хранилище ОС: считает вызовы, которых быть не должно."""

    def __init__(self, der: bytes) -> None:
        self.der = der
        self.installs = 0
        self.calls: list[bool] = []

    def __call__(self, host: str, port: int, timeout: float, verify: bool) -> bytes:
        del host, port, timeout
        self.calls.append(verify)
        if verify:
            error = ssl.SSLCertVerificationError(1, "unable to get local issuer certificate")
            error.verify_code = 20
            error.verify_message = "unable to get local issuer certificate"
            raise error
        return self.der

    def install(self, *args: object, **kwargs: object) -> None:
        del args, kwargs
        self.installs += 1


class StubClient:
    def __init__(self) -> None:
        self.info = SandboxInfo(name="demo", agent="shell", state="running", image="")
        self.pem = _certificate()[0].public_bytes(serialization.Encoding.PEM).decode("ascii")

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del name, on_output
        return self.info.model_copy(deep=True)

    def policy_list(self, *, on_output: object = None) -> PolicyRules:
        del on_output
        return PolicyRules(
            rules=[
                PolicyRule(
                    resource_type="network",
                    decision="allow",
                    resources=["ai.example.local:443"],
                    sandbox_id="demo",
                )
            ]
        )

    def sandbox_curl(
        self, sandbox: str, url: str, *, on_output: object = None
    ) -> SandboxCommandResult:
        del sandbox, url, on_output
        return SandboxCommandResult(exit_code=0, stdout="200", stderr="")

    def sandbox_openssl(
        self,
        sandbox: str,
        host: str,
        port: int,
        *,
        proxy: str | None = None,
        on_output: object = None,
    ) -> SandboxCommandResult:
        del sandbox, host, port, proxy, on_output
        return SandboxCommandResult(exit_code=0, stdout=self.pem, stderr="")

    def sandbox_node(
        self, sandbox: str, url: str, *, on_output: object = None
    ) -> SandboxCommandResult:
        del sandbox, url, on_output
        return SandboxCommandResult(exit_code=0, stdout="HTTP 200\n", stderr="")

    def sandbox_env_value(self, sandbox: str, env: str, *, on_output: object = None) -> str | None:
        del sandbox, env, on_output
        return "http://gateway.docker.internal:3128"

    def list_certificate_files(self, sandbox: str, *, on_output: object = None) -> list[str]:
        del sandbox, on_output
        return []

    def cancel_active(self) -> int:
        return 0

    def __getattr__(self, item: str) -> Any:
        raise AttributeError(item)


async def test_host_untrusted_fix_host_and_installer_never_called(tmp_path: Path) -> None:
    _cert, der = _certificate()
    installer = FakeTrustStoreInstaller(der)
    library = LibraryService(SettingsStore(tmp_path / "settings.json"))
    library.create_library(tmp_path / "lib", "Test library")
    providers = library.current().root / "providers"
    providers.mkdir(parents=True, exist_ok=True)
    (providers / "corp.yaml").write_text(
        "schema: 1\n"
        "title: Corp\n"
        "endpoint: https://ai.example.local/v1\n"
        "local: false\n"
        "certificates:\n"
        "  - corp-root-ca\n",
        encoding="utf-8",
    )
    engine = OperationEngine(
        EventBus(),
        OperationLogs(tmp_path / "ops"),
        OperationHistory(tmp_path / "ops"),
        SecretScrubber(),
        cancel_grace=0.5,
    )
    service = CertificateService(
        engine=engine,
        library=library,
        client=cast(SbxApi, StubClient()),
        resolver=lambda host: ["192.0.2.19"],
        connector=installer,
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status.value == "succeeded"
    verdict = next(step for step in done.steps if step.id == "verdict")
    assert verdict.detail["verdict"] == "fix_host"
    assert verdict.detail["chainVerifiedAt"] == "host"
    assert installer.calls == [True, False]
    assert installer.installs == 0
