"""Сценарии операции cert.tls_check на подделке клиента и подменённой проверке хоста."""

from __future__ import annotations

import asyncio
import ssl
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest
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
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import (
    SandboxCommandResult,
    certificate_file_name,
)
from sbx_studio.sbx.models import PolicyRule, PolicyRules, SandboxInfo, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

NOW = datetime(2026, 12, 16, 12, 0, 0, tzinfo=UTC)


def _make_certificate(
    common_name: str = "ai.example.local", issuer_name: str = "Corp CA"
) -> x509.Certificate:
    key = ec.generate_private_key(ec.SECP256R1())
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common_name)])
    issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, issuer_name)])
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
    return certificate


SERVER_CERT = _make_certificate()
SERVER_DER = SERVER_CERT.public_bytes(serialization.Encoding.DER)
DIRECT_CERT = _make_certificate("direct.local", "Direct CA")
DIRECT_PEM = DIRECT_CERT.public_bytes(serialization.Encoding.PEM).decode("ascii")
PROXY_CERT = _make_certificate("proxy.local", "Proxy CA")
PROXY_PEM = PROXY_CERT.public_bytes(serialization.Encoding.PEM).decode("ascii")
SERVER_PEM = SERVER_CERT.public_bytes(serialization.Encoding.PEM).decode("ascii")


class InstallerSpy:
    """Подделка «установщика» в системное хранилище: ядро не должно её звать."""

    def __init__(self) -> None:
        self.installs = 0

    def install(self, *args: object, **kwargs: object) -> None:
        del args, kwargs
        self.installs += 1


class FakeConnector(InstallerSpy):
    """Соединитель TLS с поддельными исходами и счётчиком «установок»."""

    def __init__(
        self,
        *,
        mode: str = "trusted",
        verify_code: int = 20,
        message: str = "unable to get local issuer certificate",
    ) -> None:
        super().__init__()
        self.mode = mode
        self.verify_code = verify_code
        self.message = message
        self.calls: list[bool] = []

    def __call__(self, host: str, port: int, timeout: float, verify: bool) -> bytes:
        del host, port, timeout
        self.calls.append(verify)
        if self.mode == "network":
            raise ConnectionRefusedError("connection refused")
        if self.mode == "untrusted" and verify:
            error = ssl.SSLCertVerificationError(1, self.message)
            error.verify_code = self.verify_code
            error.verify_message = self.message
            raise error
        return SERVER_DER


class StubClient:
    """Клиент-заглушка: песочницы, правила, команды проверки TLS в памяти."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.rules = PolicyRules(
            rules=[
                PolicyRule(
                    resource_type="network",
                    decision="allow",
                    resources=["ai.example.local:443"],
                    sandbox_id="demo",
                    editable=True,
                )
            ]
        )
        self.policy_error: SbxError | None = None
        self.curl_result = SandboxCommandResult(exit_code=0, stdout="200", stderr="")
        self.openssl_result = SandboxCommandResult(
            exit_code=0, stdout=f"CONNECTED(00000003)\n{SERVER_PEM}\n", stderr=""
        )
        self.proxy_openssl_result: SandboxCommandResult | None = None
        self.node_result = SandboxCommandResult(exit_code=0, stdout="HTTP 200\n", stderr="")
        self.proxy_value: str | None = "http://gateway.docker.internal:3128"
        self.cert_files: list[str] = []
        self.cert_files_error: SbxError | None = None
        self.calls: list[tuple[str, object]] = []
        self.cancel_active_calls = 0
        self.block_curl = False
        self.curl_started = threading.Event()
        self.curl_release = threading.Event()

    def add(self, name: str, *, state: str = "running") -> SandboxInfo:
        info = SandboxInfo(name=name, agent="shell", state=state, image="")
        self.infos[name] = info
        return info

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        self.calls.append(("inspect", name))
        info = self.infos.get(name)
        if info is None:
            raise SbxError(
                "sbx.command_failed",
                {"args": ["inspect", name], "exitCode": 1},
                f"inspect {name} failed",
                raw=f"error: sandbox '{name}' not found\n",
                exit_code=1,
            )
        return info.model_copy(deep=True)

    def policy_list(self, *, on_output: object = None) -> PolicyRules:
        del on_output
        self.calls.append(("policy_list", None))
        if self.policy_error is not None:
            raise self.policy_error
        return self.rules

    def sandbox_curl(
        self, sandbox: str, url: str, *, on_output: object = None
    ) -> SandboxCommandResult:
        del on_output
        self.calls.append(("sandbox_curl", (sandbox, url)))
        if self.block_curl:
            self.curl_started.set()
            self.curl_release.wait(timeout=5.0)
            if self.cancel_active_calls:
                raise SbxError("sbx.cancelled", {"args": []}, "curl cancelled")
        return self.curl_result

    def sandbox_openssl(
        self,
        sandbox: str,
        host: str,
        port: int,
        *,
        proxy: str | None = None,
        on_output: object = None,
    ) -> SandboxCommandResult:
        del on_output
        self.calls.append(("sandbox_openssl", (sandbox, host, port, proxy)))
        if proxy is not None and self.proxy_openssl_result is not None:
            return self.proxy_openssl_result
        return self.openssl_result

    def sandbox_node(
        self, sandbox: str, url: str, *, on_output: object = None
    ) -> SandboxCommandResult:
        del on_output
        self.calls.append(("sandbox_node", (sandbox, url)))
        return self.node_result

    def sandbox_env_value(self, sandbox: str, env: str, *, on_output: object = None) -> str | None:
        del on_output
        self.calls.append(("sandbox_env_value", (sandbox, env)))
        return self.proxy_value

    def list_certificate_files(self, sandbox: str, *, on_output: object = None) -> list[str]:
        del on_output
        self.calls.append(("list_certificate_files", sandbox))
        if self.cert_files_error is not None:
            raise self.cert_files_error
        return list(self.cert_files)

    def list_all_templates(self, *, on_output: object = None) -> list[TemplateImage]:
        del on_output
        return []

    def cancel_active(self) -> int:
        self.cancel_active_calls += 1
        self.curl_release.set()
        return 1

    def __getattr__(self, item: str) -> Any:
        raise AttributeError(item)


def _write_provider(
    library: LibraryService,
    *,
    name: str = "corp",
    endpoint: str = "https://ai.example.local/v1",
    certificates: list[str] | None = None,
) -> None:
    cert_items = list(certificates or [])
    cert_line = "certificates: []\n"
    if cert_items:
        cert_line = "certificates:\n" + "".join(f"  - {item}\n" for item in cert_items)
    text = f"schema: 1\ntitle: Corp\nendpoint: {endpoint}\nlocal: false\n{cert_line}"
    path = library.current().root / "providers" / f"{name}.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _setup(
    tmp_path: Path,
    *,
    client: StubClient | None = None,
    resolver: object = None,
    connector: object = None,
    endpoint: str = "https://ai.example.local/v1",
    certificates: list[str] | None = None,
    provider_name: str = "corp",
) -> tuple[CertificateService, OperationEngine, LibraryService, StubClient | None]:
    library = LibraryService(SettingsStore(tmp_path / "settings.json"))
    library.create_library(tmp_path / "lib", "Test library")
    _write_provider(library, name=provider_name, endpoint=endpoint, certificates=certificates)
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
        client=cast(SbxApi, client) if client is not None else None,
        resolver=resolver,  # type: ignore[arg-type]
        connector=connector,  # type: ignore[arg-type]
    )
    return service, engine, library, client


def _step(operation: Any, step_id: str) -> Any:
    return next(step for step in operation.steps if step.id == step_id)


async def test_tls_check_ok_all_steps(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    connector = FakeConnector()
    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=lambda host: ["192.0.2.19"],
        connector=connector,
        certificates=["corp-root-ca"],
    )

    op = service.submit_tls_check("demo", "corp")
    assert op.type == "cert.tls_check"
    assert op.object == "demo"
    assert op.title.code == "op.cert.tls_check"
    assert op.title.params == {"provider": "corp", "sandbox": "demo"}

    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert done.error is None
    assert [step.id for step in done.steps] == [
        "check",
        "resolve",
        "host",
        "rule",
        "sandbox",
        "chain",
        "agent",
        "verdict",
    ]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert _step(done, "check").detail == {
        "provider": "corp",
        "endpoint": "https://ai.example.local/v1",
        "host": "ai.example.local",
        "port": 443,
        "scheme": "https",
    }
    assert _step(done, "resolve").detail == {
        "resolved": True,
        "addresses": ["192.0.2.19"],
    }
    host = _step(done, "host").detail
    assert host["ok"] is True
    assert host["trusted"] is True
    assert host["subject"] == "CN=ai.example.local"
    assert host["issuer"] == "CN=Corp CA"
    assert host["notAfter"].endswith("Z")
    assert len(host["fingerprint"]) == 64
    assert isinstance(host["daysLeft"], int)
    assert _step(done, "rule").detail == {
        "granted": True,
        "resource": "ai.example.local:443",
        "source": "rule",
    }
    assert _step(done, "sandbox").detail == {"ok": True, "httpCode": 200}
    chain = _step(done, "chain").detail
    assert chain == {
        "proxy": "gateway.docker.internal:3128",
        "directIssuer": "CN=Corp CA",
        "proxyIssuer": "CN=Corp CA",
        "same": True,
    }
    assert _step(done, "agent").detail == {"ok": True, "httpCode": 200}
    assert _step(done, "verdict").detail == {
        "verdict": "ok",
        "chainVerifiedAt": "sandbox",
        "hostTrusted": True,
        "sandboxOk": True,
        "ruleGranted": True,
        "certificate": None,
    }
    assert connector.calls == [True]
    assert connector.installs == 0
    assert client.cancel_active_calls == 0
    assert [name for name, _ in client.calls] == [
        "inspect",
        "policy_list",
        "sandbox_curl",
        "sandbox_env_value",
        "sandbox_openssl",
        "sandbox_openssl",
        "sandbox_node",
    ]


async def test_tls_check_host_untrusted_gives_fix_host(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    connector = FakeConnector(mode="untrusted", verify_code=20)
    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=lambda host: ["192.0.2.19"],
        connector=connector,
        certificates=["corp-root-ca"],
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    # Диагностика завершилась успешно, хотя вердикт — проблема на хосте.
    assert done.status is OperationStatus.SUCCEEDED
    host = _step(done, "host")
    assert host.status is StepStatus.FAILED
    assert host.detail["trusted"] is False
    assert host.detail["verifyCode"] == 20
    assert host.detail["subject"] == "CN=ai.example.local"
    verdict = _step(done, "verdict")
    assert verdict.status is StepStatus.FAILED
    assert verdict.detail == {
        "verdict": "fix_host",
        "chainVerifiedAt": "host",
        "hostTrusted": False,
        "sandboxOk": True,
        "ruleGranted": True,
        "certificate": None,
    }
    assert connector.calls == [True, False]
    assert connector.installs == 0


async def test_tls_check_sandbox_untrusted_proposes_certificate(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.curl_result = SandboxCommandResult(
        exit_code=60,
        stdout="000",
        stderr="SSL certificate verify result: unable to get local issuer certificate (20)",
    )
    client.node_result = SandboxCommandResult(
        exit_code=0,
        stdout="ERR UNABLE_TO_VERIFY_LEAF_SIGNATURE unable to verify\n",
        stderr="",
    )
    client.cert_files = [certificate_file_name("corp-root-ca")]
    connector = FakeConnector()
    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=lambda host: ["192.0.2.19"],
        connector=connector,
        certificates=["corp-root-ca", "corp-ca"],
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "sandbox").status is StepStatus.FAILED
    assert _step(done, "sandbox").detail == {
        "ok": False,
        "reason": "issuer_untrusted",
        "verifyCode": 20,
        "message": "SSL certificate verify result: unable to get local issuer certificate (20)",
    }
    assert _step(done, "agent").detail == {
        "ok": False,
        "reason": "issuer_untrusted",
        "code": "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
        "message": "unable to verify",
    }
    verdict = _step(done, "verdict")
    assert verdict.status is StepStatus.FAILED
    assert verdict.detail == {
        "verdict": "fix_sandbox",
        "chainVerifiedAt": "sandbox",
        "hostTrusted": True,
        "sandboxOk": False,
        "ruleGranted": True,
        "certificate": "corp-ca",
    }
    assert ("list_certificate_files", "demo") in client.calls


async def test_tls_check_fix_sandbox_all_installed_takes_first(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.curl_result = SandboxCommandResult(exit_code=60, stdout="000", stderr="failed (18)")
    client.cert_files = [
        certificate_file_name("corp-root-ca"),
        certificate_file_name("corp-ca"),
    ]
    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=lambda host: ["192.0.2.19"],
        connector=FakeConnector(),
        certificates=["corp-root-ca", "corp-ca"],
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "verdict").detail["verdict"] == "fix_sandbox"
    assert _step(done, "verdict").detail["certificate"] == "corp-root-ca"


async def test_tls_check_fix_sandbox_without_certificates(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.curl_result = SandboxCommandResult(exit_code=60, stdout="000", stderr="failed (20)")
    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=lambda host: ["192.0.2.19"],
        connector=FakeConnector(),
        certificates=[],
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    verdict = _step(done, "verdict").detail
    assert verdict["verdict"] == "fix_sandbox"
    assert verdict["certificate"] is None
    assert all(name != "list_certificate_files" for name, _ in client.calls)


async def test_tls_check_rule_not_granted_gives_fix_network(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.rules = PolicyRules(
        rules=[
            PolicyRule(
                resource_type="network",
                decision="allow",
                resources=["other.example.local:443"],
                sandbox_id="demo",
            )
        ]
    )
    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=lambda host: ["192.0.2.19"],
        connector=FakeConnector(),
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    rule = _step(done, "rule")
    assert rule.status is StepStatus.FAILED
    assert rule.detail == {"granted": False, "resource": "ai.example.local:443"}
    verdict = _step(done, "verdict").detail
    assert verdict["verdict"] == "fix_network"
    assert verdict["ruleGranted"] is False
    assert verdict["chainVerifiedAt"] is None


async def test_tls_check_name_unresolved_gives_fix_name(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    connector = FakeConnector()

    def failing(host: str) -> list[str]:
        raise OSError("Name or service not known")

    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=failing,
        connector=connector,
        certificates=["corp-root-ca"],
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == [
        "check",
        "resolve",
        "host",
        "rule",
        "sandbox",
        "chain",
        "agent",
        "verdict",
    ]
    resolve = _step(done, "resolve")
    assert resolve.status is StepStatus.FAILED
    assert resolve.detail["resolved"] is False
    assert "Name or service not known" in resolve.detail["error"]
    assert _step(done, "host").status is StepStatus.SKIPPED
    assert _step(done, "host").detail == {"reason": "name_unresolved"}
    assert _step(done, "rule").status is StepStatus.SUCCEEDED
    for step_id in ("sandbox", "chain", "agent"):
        assert _step(done, step_id).status is StepStatus.SKIPPED
        assert _step(done, step_id).detail == {"reason": "name_unresolved"}
    verdict = _step(done, "verdict")
    assert verdict.status is StepStatus.FAILED
    assert verdict.detail == {
        "verdict": "fix_name",
        "chainVerifiedAt": None,
        "hostTrusted": None,
        "sandboxOk": None,
        "ruleGranted": True,
        "certificate": None,
    }
    assert connector.calls == []
    assert all(
        name not in {"sandbox_curl", "sandbox_openssl", "sandbox_node"} for name, _ in client.calls
    )


async def test_tls_check_http_endpoint_gives_not_https(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    connector = FakeConnector()
    resolver_calls: list[str] = []

    def resolver(host: str) -> list[str]:
        resolver_calls.append(host)
        return ["127.0.0.1"]

    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=resolver,
        connector=connector,
        endpoint="http://localhost:11434/v1",
        certificates=["corp-root-ca"],
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "check").detail == {
        "provider": "corp",
        "endpoint": "http://localhost:11434/v1",
        "host": "localhost",
        "port": 11434,
        "scheme": "http",
    }
    for step_id in ("resolve", "host", "rule", "sandbox", "chain", "agent"):
        assert _step(done, step_id).status is StepStatus.SKIPPED
        assert _step(done, step_id).detail == {"reason": "not_https"}
    verdict = _step(done, "verdict")
    assert verdict.status is StepStatus.FAILED
    assert verdict.detail == {
        "verdict": "not_https",
        "chainVerifiedAt": None,
        "hostTrusted": None,
        "sandboxOk": None,
        "ruleGranted": None,
        "certificate": None,
    }
    assert resolver_calls == []
    assert connector.calls == []
    assert [name for name, _ in client.calls] == ["inspect"]


async def test_tls_check_chain_differs_gives_fix_host(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.proxy_openssl_result = SandboxCommandResult(
        exit_code=0, stdout=f"{PROXY_PEM}\n", stderr=""
    )
    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=lambda host: ["192.0.2.19"],
        connector=FakeConnector(),
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    chain = _step(done, "chain")
    assert chain.status is StepStatus.FAILED
    assert chain.detail["same"] is False
    assert chain.detail["directIssuer"] == "CN=Corp CA"
    assert chain.detail["proxyIssuer"] == "CN=Proxy CA"
    verdict = _step(done, "verdict").detail
    assert verdict["verdict"] == "fix_host"
    assert verdict["chainVerifiedAt"] == "host"


async def test_tls_check_sandbox_403_gives_fix_network(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.curl_result = SandboxCommandResult(exit_code=0, stdout="403", stderr="")
    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=lambda host: ["192.0.2.19"],
        connector=FakeConnector(),
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "sandbox").detail == {
        "ok": False,
        "reason": "policy",
        "httpCode": 403,
    }
    verdict = _step(done, "verdict").detail
    assert verdict["verdict"] == "fix_network"
    assert verdict["sandboxOk"] is False


async def test_tls_check_rules_unavailable_skipped(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.policy_error = SbxError(
        "sbx.command_failed", {"args": ["policy", "ls"], "exitCode": 1}, "policy ls denied"
    )
    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=lambda host: ["192.0.2.19"],
        connector=FakeConnector(),
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    rule = _step(done, "rule")
    assert rule.status is StepStatus.SKIPPED
    assert rule.detail == {"reason": "rules_unavailable"}
    log = engine.logs.read_text(op.id)
    assert "cannot read network rules" in log
    assert "policy ls denied" in log
    verdict = _step(done, "verdict").detail
    assert verdict["verdict"] == "ok"
    assert verdict["ruleGranted"] is None


async def test_tls_check_no_curl_and_no_node_skipped(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    missing_curl = 'OCI runtime exec failed: exec: "curl": executable file not found in $PATH'
    client.curl_result = SandboxCommandResult(exit_code=127, stdout="", stderr=missing_curl)
    client.node_result = SandboxCommandResult(
        exit_code=127,
        stdout="",
        stderr='OCI runtime exec failed: exec: "node": executable file not found in $PATH',
    )
    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=lambda host: ["192.0.2.19"],
        connector=FakeConnector(),
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "sandbox").status is StepStatus.SKIPPED
    assert _step(done, "sandbox").detail == {"reason": "no_curl"}
    assert _step(done, "agent").status is StepStatus.SKIPPED
    assert _step(done, "agent").detail == {"reason": "no_node"}
    verdict = _step(done, "verdict").detail
    assert verdict["verdict"] == "ok"
    assert verdict["sandboxOk"] is None
    assert verdict["chainVerifiedAt"] == "sandbox"


async def test_tls_check_cancel_during_sandbox_request_interrupts(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.block_curl = True
    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=lambda host: ["192.0.2.19"],
        connector=FakeConnector(),
    )

    op = service.submit_tls_check("demo", "corp")
    for _ in range(500):
        if client.curl_started.is_set():
            break
        await asyncio.sleep(0.01)
    assert client.curl_started.is_set()

    engine.cancel(op.id)
    done = await engine.wait_terminal(op.id, timeout=5.0)

    assert done.status is OperationStatus.INTERRUPTED
    assert client.cancel_active_calls >= 1


async def test_tls_check_missing_and_stopped_sandbox_fail_operation(tmp_path: Path) -> None:
    client = StubClient()
    service, engine, _library, _ = _setup(tmp_path, client=client)

    missing = service.submit_tls_check("ghost", "corp")
    done = await engine.wait_terminal(missing.id)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None and done.error.code == "sandbox.not_found"
    assert done.error.params == {"name": "ghost"}

    client.add("stopped", state="stopped")
    stopped = service.submit_tls_check("stopped", "corp")
    done = await engine.wait_terminal(stopped.id)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "certificate.sandbox_not_running"
    assert done.error.params == {"name": "stopped", "state": "stopped"}


def test_tls_check_service_errors_before_start(tmp_path: Path) -> None:
    service, engine, _library, _ = _setup(tmp_path, client=None)
    with pytest.raises(CodeError) as caught:
        service.submit_tls_check("demo", "corp")
    assert caught.value.body.code == "system.no_sbx"

    client = StubClient()
    service, engine, _library, _ = _setup(tmp_path / "with-client", client=client)
    with pytest.raises(CodeError) as caught:
        service.submit_tls_check("demo", "missing-provider")
    assert caught.value.body.code == "tls.provider_not_found"
    assert caught.value.body.params == {"value": "missing-provider"}
    assert engine.list() == []


async def test_tls_check_invalid_endpoint_fails_operation(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    service, engine, _library, _ = _setup(
        tmp_path,
        client=client,
        resolver=lambda host: ["127.0.0.1"],
        connector=FakeConnector(),
        endpoint="not-a-url",
    )

    op = service.submit_tls_check("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "tls.endpoint_invalid"
    assert _step(done, "check").detail == {"reason": "endpoint_invalid"}
