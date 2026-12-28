"""Операции сертификатов песочницы и команды адаптера (T-2.7.17, FR-CRT-07)."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable, Sequence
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
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.platform.processes import OutputCallback, ProcessResult
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import (
    SandboxesCommands,
    certificate_file_name,
    certificate_in_store_args,
    install_certificate_file_args,
    list_certificate_files_args,
    remove_certificate_file_args,
    update_ca_certificates_args,
    verify_certificate_args,
    write_verify_certificate_args,
)
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import SandboxInfo, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

NOW = datetime(2026, 12, 16, 12, 0, 0, tzinfo=UTC)
CERT_NAME = "corp-ca"
FILE_NAME = certificate_file_name(CERT_NAME)


def _certificate_pem() -> str:
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Corp CA")])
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
    return certificate.public_bytes(serialization.Encoding.PEM).decode("ascii")


def _not_found(name: str) -> SbxError:
    return SbxError(
        "sbx.command_failed",
        {"args": ["inspect", name, "--format", "json"], "exitCode": 1},
        f"inspect {name} failed",
        raw=f"error: sandbox '{name}' not found\n",
        exit_code=1,
    )


class StubClient:
    """Клиент-заглушка: состояние песочниц и списка файлов сертификатов в памяти."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.templates: list[TemplateImage] = []
        self.cert_files: set[str] = set()
        self.store_links: set[str] = set()
        self.store_link_missing = False
        self.calls: list[tuple[str, object]] = []
        self.verify_output = "/tmp/sbx-studio-verify.pem: OK\n"
        self.verify_error: Exception | None = None
        self.remove_keeps_file = False
        self.block_install = False
        self.install_started = threading.Event()
        self.install_release = threading.Event()
        self.block_verify = False
        self.verify_started = threading.Event()
        self.verify_release = threading.Event()
        self.removed_once = False
        self.cancel_active_calls = 0

    def add(self, name: str, *, state: str = "running", image: str = "") -> SandboxInfo:
        info = SandboxInfo(name=name, agent="shell", state=state, image=image)
        self.infos[name] = info
        return info

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        self.calls.append(("inspect", name))
        info = self.infos.get(name)
        if info is None:
            raise _not_found(name)
        return info.model_copy(deep=True)

    def list_all_templates(self, *, on_output: object = None) -> list[TemplateImage]:
        del on_output
        return list(self.templates)

    def install_certificate_file(
        self,
        sandbox: str,
        file_name: str,
        pem: bytes,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        del on_output
        self.calls.append(("install_certificate_file", (sandbox, file_name, pem)))
        if self.block_install:
            self.install_started.set()
            self.install_release.wait(timeout=5.0)
            if self.cancel_active_calls:
                raise SbxError("sbx.cancelled", {"args": []}, "install cancelled")
        self.cert_files.add(file_name)
        self.store_links.add(file_name)

    def update_ca_certificates(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> None:
        self.calls.append(("update_ca_certificates", sandbox))
        if on_output is not None:
            on_output("stdout", "2 added, 0 removed")
            on_output("stdout", f"Adding debian:{FILE_NAME}")

    def remove_certificate_file(
        self,
        sandbox: str,
        file_name: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        del on_output
        self.calls.append(("remove_certificate_file", (sandbox, file_name)))
        self.removed_once = True
        if not self.remove_keeps_file:
            self.cert_files.discard(file_name)
            self.store_links.discard(file_name)

    def list_certificate_files(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> list[str]:
        del on_output
        self.calls.append(("list_certificate_files", sandbox))
        if self.block_verify and self.removed_once:
            self.verify_started.set()
            self.verify_release.wait(timeout=5.0)
        return sorted(self.cert_files)

    def verify_certificate(
        self, sandbox: str, cert_pem: bytes, *, on_output: OutputCallback | None = None
    ) -> str:
        del on_output
        self.calls.append(("verify_certificate", (sandbox, cert_pem)))
        if self.verify_error is not None:
            raise self.verify_error
        return self.verify_output

    def certificate_in_store(
        self, sandbox: str, file_name: str, *, on_output: OutputCallback | None = None
    ) -> bool:
        del on_output
        self.calls.append(("certificate_in_store", (sandbox, file_name)))
        if self.block_verify:
            self.verify_started.set()
            self.verify_release.wait(timeout=5.0)
        if self.store_link_missing:
            return False
        return file_name in self.store_links

    def stop_agent_server(self, sandbox: str, *, on_output: OutputCallback | None = None) -> None:
        del on_output
        self.calls.append(("stop_agent_server", sandbox))

    def wake_agent(self, sandbox: str, *, on_output: OutputCallback | None = None) -> None:
        del on_output
        self.calls.append(("wake_agent", sandbox))

    def agent_models(self, sandbox: str, *, on_output: OutputCallback | None = None) -> list[str]:
        del on_output
        self.calls.append(("agent_models", sandbox))
        return []

    def cancel_active(self) -> int:
        self.cancel_active_calls += 1
        self.install_release.set()
        return 1

    def __getattr__(self, item: str) -> Any:
        raise AttributeError(item)


def _service(
    tmp_path: Path, client: StubClient | None, *, with_cert: bool = True
) -> tuple[CertificateService, OperationEngine, LibraryService]:
    library = LibraryService(SettingsStore(tmp_path / "settings.json"))
    library.create_library(tmp_path / "lib", "Test library")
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
    )
    if with_cert:
        service.import_certificate(CERT_NAME, _certificate_pem(), now=NOW)
    return service, engine, library


def _step(operation: Any, step_id: str) -> Any:
    return next(step for step in operation.steps if step.id == step_id)


# --- команды адаптера --------------------------------------------------------


class _Host(SandboxesCommands):
    def __init__(self, results: list[ProcessResult]) -> None:
        self.results = list(results)
        self.calls: list[dict[str, object]] = []

    def _run(
        self,
        args: Sequence[str],
        *,
        stdin: bytes | None = None,
        timeout: float | None = None,
        on_output: OutputCallback | None = None,
    ) -> ProcessResult:
        del timeout, on_output
        self.calls.append({"args": list(args), "stdin": stdin})
        return self.results.pop(0)


def _ok(stdout: str = "") -> ProcessResult:
    return ProcessResult(exit_code=0, stdout=stdout, stderr="", duration_ms=1)


def test_certificate_args_root_without_shell() -> None:
    assert install_certificate_file_args("demo", FILE_NAME) == [
        "exec",
        "-u",
        "root",
        "demo",
        "--",
        "tee",
        "/usr/local/share/ca-certificates/sbx-studio-corp-ca.crt",
    ]
    assert update_ca_certificates_args("demo") == [
        "exec",
        "-u",
        "root",
        "demo",
        "--",
        "update-ca-certificates",
    ]
    assert remove_certificate_file_args("demo", FILE_NAME) == [
        "exec",
        "-u",
        "root",
        "demo",
        "--",
        "rm",
        "-f",
        "/usr/local/share/ca-certificates/sbx-studio-corp-ca.crt",
    ]
    assert list_certificate_files_args("demo") == [
        "exec",
        "demo",
        "--",
        "ls",
        "/usr/local/share/ca-certificates",
    ]
    assert write_verify_certificate_args("demo") == [
        "exec",
        "demo",
        "--",
        "tee",
        "/tmp/sbx-studio-verify.pem",
    ]
    assert certificate_in_store_args("demo", FILE_NAME) == [
        "exec",
        "demo",
        "--",
        "test",
        "-e",
        "/etc/ssl/certs/sbx-studio-corp-ca.pem",
    ]
    assert verify_certificate_args("demo") == [
        "exec",
        "demo",
        "--",
        "openssl",
        "verify",
        "-CAfile",
        "/etc/ssl/certs/ca-certificates.crt",
        "/tmp/sbx-studio-verify.pem",
    ]
    for args in (
        install_certificate_file_args("demo", FILE_NAME),
        update_ca_certificates_args("demo"),
        remove_certificate_file_args("demo", FILE_NAME),
        list_certificate_files_args("demo"),
        write_verify_certificate_args("demo"),
        verify_certificate_args("demo"),
        certificate_in_store_args("demo", FILE_NAME),
    ):
        assert "bash" not in args
        assert "sh" not in args
        assert "-c" not in args


def test_commands_pass_content_only_by_stdin() -> None:
    marker = b"-----BEGIN CERTIFICATE-----\nPEM-BODY\n-----END CERTIFICATE-----\n"
    host = _Host(
        [
            _ok(),
            _ok(),
            _ok(),
            _ok("proxy-ca.pem\nsbx-studio-corp-ca.crt\n"),
            _ok(),
            _ok("/tmp/sbx-studio-verify.pem: OK\n"),
            _ok(),
        ]
    )

    host.install_certificate_file("demo", FILE_NAME, marker)
    host.update_ca_certificates("demo")
    host.remove_certificate_file("demo", FILE_NAME)
    assert host.list_certificate_files("demo") == ["proxy-ca.pem", "sbx-studio-corp-ca.crt"]
    assert host.verify_certificate("demo", marker) == "/tmp/sbx-studio-verify.pem: OK"

    assert host.certificate_in_store("demo", FILE_NAME) is True
    missing = _Host([ProcessResult(exit_code=1, stdout="", stderr="", duration_ms=1)])
    assert missing.certificate_in_store("demo", FILE_NAME) is False
    assert missing.calls[0]["args"] == certificate_in_store_args("demo", FILE_NAME)

    calls = host.calls
    assert calls[0]["args"] == install_certificate_file_args("demo", FILE_NAME)
    assert calls[0]["stdin"] == marker
    assert "PEM-BODY" not in " ".join(str(part) for part in calls[0]["args"] or [])
    assert calls[4]["args"] == write_verify_certificate_args("demo")
    assert calls[4]["stdin"] == marker
    assert calls[5]["args"] == verify_certificate_args("demo")


def test_fake_sbx_certificate_commands_raise_demo_no_record(tmp_path: Path) -> None:
    fake = FakeSbx(RecordStore(tmp_path))
    actions: list[Callable[[], object]] = [
        lambda: fake.install_certificate_file("demo", FILE_NAME, b"pem"),
        lambda: fake.update_ca_certificates("demo"),
        lambda: fake.remove_certificate_file("demo", FILE_NAME),
        lambda: fake.list_certificate_files("demo"),
        lambda: fake.verify_certificate("demo", b"pem"),
        lambda: fake.certificate_in_store("demo", FILE_NAME),
    ]
    for action in actions:
        try:
            action()
        except SbxError as error:
            assert error.body.code == "sbx.demo_no_record"
        else:  # pragma: no cover
            raise AssertionError("expected sbx.demo_no_record")


# --- операции cert.install / cert.uninstall -----------------------------------


async def test_install_success_order_and_restart_skipped_for_shell(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_install("demo", CERT_NAME)
    assert op.type == "cert.install"
    assert op.object == "demo"
    assert op.queue_class is None
    assert op.title.code == "op.cert.install"
    assert op.title.params == {"name": CERT_NAME, "sandbox": "demo"}

    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "install", "verify", "restart"]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps[:3])
    restart = _step(done, "restart")
    assert restart.status is StepStatus.SKIPPED
    assert restart.detail == {"reason": "no_agent_server"}
    names = [name for name, _ in client.calls]
    assert names == [
        "inspect",
        "install_certificate_file",
        "update_ca_certificates",
        "certificate_in_store",
        "verify_certificate",
    ]
    assert _step(done, "verify").detail == {"inStore": True, "issuerTrusted": True}
    install_args = client.calls[1][1]
    assert isinstance(install_args, tuple)
    assert install_args[0] == "demo"
    assert install_args[1] == FILE_NAME
    assert install_args[2].startswith(b"-----BEGIN CERTIFICATE-----")
    verify_args = client.calls[4][1]
    assert isinstance(verify_args, tuple)
    assert verify_args[1] == install_args[2]
    assert FILE_NAME in client.cert_files
    log = engine.logs.read_text(op.id)
    assert "2 added, 0 removed" in log
    assert "no_agent_server" in log


async def test_install_stopped_sandbox_not_woken(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="stopped")
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_install("demo", CERT_NAME)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "certificate.sandbox_not_running"
    assert done.error.params == {"name": "demo", "state": "stopped"}
    assert client.calls == [("inspect", "demo")]
    assert _step(done, "check").status is StepStatus.FAILED


async def test_install_missing_certificate_fails_check(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    service, engine, _ = _service(tmp_path, client, with_cert=False)

    op = service.submit_install("demo", CERT_NAME)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "certificate.not_found"
    assert done.error.params == {"value": CERT_NAME}
    assert client.calls == []


async def test_install_missing_sandbox_fails_check(tmp_path: Path) -> None:
    client = StubClient()
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_install("ghost", CERT_NAME)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sandbox.not_found"
    assert done.error.params == {"name": "ghost"}


async def test_install_untrusted_issuer_is_a_warning(tmp_path: Path) -> None:
    """Промежуточный центр раньше корневого: в хранилище, но издатель ещё не доверен."""
    client = StubClient()
    client.add("demo", state="running")
    client.verify_output = (
        "error 20 at 0 depth lookup: unable to get local issuer certificate\n"
        "/tmp/sbx-studio-verify.pem: verification failed\n"
    )
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_install("demo", CERT_NAME)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    verify = _step(done, "verify")
    assert verify.status is StepStatus.SUCCEEDED
    assert verify.detail == {"inStore": True, "issuerTrusted": False}
    assert "issuer is not trusted" in engine.logs.read_text(op.id)


async def test_install_not_linked_in_store_fails(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.store_link_missing = True
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_install("demo", CERT_NAME)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "certificate.verify_failed"
    assert done.error.params == {"name": CERT_NAME, "sandbox": "demo"}
    assert _step(done, "verify").status is StepStatus.FAILED
    assert _step(done, "verify").detail == {"inStore": False}


async def test_install_cancel_during_install_interrupts(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.block_install = True
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_install("demo", CERT_NAME)
    for _ in range(500):
        if client.install_started.is_set():
            break
        await asyncio.sleep(0.01)
    assert client.install_started.is_set()

    engine.cancel(op.id)
    done = await engine.wait_terminal(op.id, timeout=5.0)

    assert done.status is OperationStatus.INTERRUPTED
    assert client.cancel_active_calls >= 1


async def test_install_cancellation_is_rejected_after_install_step(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.block_verify = True
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_install("demo", CERT_NAME)
    for _ in range(500):
        if client.verify_started.is_set():
            break
        await asyncio.sleep(0.01)
    assert client.verify_started.is_set()
    assert _step(engine.get(op.id), "install").status is StepStatus.SUCCEEDED

    assert engine.cancel(op.id) is None
    running = engine.get(op.id)
    assert running is not None and running.cancellable is False
    client.verify_release.set()
    done = await engine.wait_terminal(op.id, timeout=5.0)

    assert done.status is OperationStatus.SUCCEEDED
    assert "certificate is installed; the operation continues without cancellation" in (
        engine.logs.read_text(op.id)
    )


async def test_uninstall_cancellation_is_rejected_after_remove_step(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.cert_files.add(FILE_NAME)
    client.block_verify = True
    service, engine, _ = _service(tmp_path, client, with_cert=False)

    op = service.submit_uninstall("demo", CERT_NAME)
    for _ in range(500):
        if client.verify_started.is_set():
            break
        await asyncio.sleep(0.01)
    assert client.verify_started.is_set()
    assert _step(engine.get(op.id), "remove").status is StepStatus.SUCCEEDED

    assert engine.cancel(op.id) is None
    running = engine.get(op.id)
    assert running is not None and running.cancellable is False
    client.verify_release.set()
    done = await engine.wait_terminal(op.id, timeout=5.0)

    assert done.status is OperationStatus.SUCCEEDED
    assert "certificate is removed; the operation continues without cancellation" in (
        engine.logs.read_text(op.id)
    )


async def test_uninstall_success_steps_and_verify(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.cert_files.add(FILE_NAME)
    service, engine, _ = _service(tmp_path, client, with_cert=False)

    op = service.submit_uninstall("demo", CERT_NAME)
    assert op.type == "cert.uninstall"
    assert op.object == "demo"
    assert op.queue_class is None
    assert op.title.code == "op.cert.uninstall"
    assert op.title.params == {"name": CERT_NAME, "sandbox": "demo"}

    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "remove", "verify", "restart"]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps[:3])
    assert _step(done, "restart").status is StepStatus.SKIPPED
    assert _step(done, "restart").detail == {"reason": "no_agent_server"}
    names = [name for name, _ in client.calls]
    assert names == [
        "inspect",
        "list_certificate_files",
        "remove_certificate_file",
        "update_ca_certificates",
        "list_certificate_files",
    ]
    assert FILE_NAME not in client.cert_files
    log = engine.logs.read_text(op.id)
    assert "2 added, 0 removed" in log


async def test_uninstall_not_installed(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    service, engine, _ = _service(tmp_path, client, with_cert=False)

    op = service.submit_uninstall("demo", CERT_NAME)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "certificate.not_installed"
    assert done.error.params == {"name": CERT_NAME, "sandbox": "demo"}
    assert all(name != "remove_certificate_file" for name, _ in client.calls)


async def test_uninstall_stopped_sandbox_not_woken(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="stopped")
    client.cert_files.add(FILE_NAME)
    service, engine, _ = _service(tmp_path, client, with_cert=False)

    op = service.submit_uninstall("demo", CERT_NAME)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "certificate.sandbox_not_running"
    assert client.calls == [("inspect", "demo")]


async def test_uninstall_verify_failed_when_file_remains(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    client.cert_files.add(FILE_NAME)
    client.remove_keeps_file = True
    service, engine, _ = _service(tmp_path, client, with_cert=False)

    op = service.submit_uninstall("demo", CERT_NAME)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "certificate.verify_failed"
    assert _step(done, "verify").status is StepStatus.FAILED


async def test_install_restarts_agent_server_for_opencode_image(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running", image="docker.io/library/opencode:0.1.0")
    client.templates = [
        TemplateImage(
            repository="docker.io/library/opencode",
            tag="0.1.0",
            digest="sha256:template",
        )
    ]
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_install("demo", CERT_NAME)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    restart = _step(done, "restart")
    assert restart.status is StepStatus.SUCCEEDED
    assert restart.detail == {"restarted": True}
    names = [name for name, _ in client.calls]
    assert names[:5] == [
        "inspect",
        "install_certificate_file",
        "update_ca_certificates",
        "certificate_in_store",
        "verify_certificate",
    ]
    assert names[5:] == ["stop_agent_server", "wake_agent", "agent_models"]
    log = engine.logs.read_text(op.id)
    assert "agent server restarted in sandbox demo" in log


async def test_uninstall_restarts_agent_server_for_opencode_image(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running", image="docker.io/library/opencode:0.1.0")
    client.templates = [
        TemplateImage(
            repository="docker.io/library/opencode",
            tag="0.1.0",
            digest="sha256:template",
        )
    ]
    client.cert_files.add(FILE_NAME)
    service, engine, _ = _service(tmp_path, client, with_cert=False)

    op = service.submit_uninstall("demo", CERT_NAME)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "remove", "verify", "restart"]
    assert _step(done, "restart").status is StepStatus.SUCCEEDED
    assert _step(done, "restart").detail == {"restarted": True}
    names = [name for name, _ in client.calls]
    assert names[-3:] == ["stop_agent_server", "wake_agent", "agent_models"]


def _assert_no_sbx(action: Callable[[], object]) -> None:
    try:
        action()
    except CodeError as error:
        assert error.body.code == "system.no_sbx"
    else:  # pragma: no cover
        raise AssertionError("expected system.no_sbx")


def test_service_without_client_reports_no_sbx(tmp_path: Path) -> None:
    service, _engine, _library = _service(tmp_path, None)
    _assert_no_sbx(lambda: service.submit_install("demo", CERT_NAME))
    _assert_no_sbx(lambda: service.submit_uninstall("demo", CERT_NAME))
