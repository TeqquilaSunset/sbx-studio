"""Контракт маршрутов сертификатов библиотеки и песочницы (T-2.7.14/15/17)."""

from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from fastapi import APIRouter
from fastapi.testclient import TestClient

from sbx_studio.api.app import create_app
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.certificates_part import build_certificates_part
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.platform.processes import OutputCallback
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxInfo, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
NOW = datetime(2026, 12, 16, 12, 0, 0, tzinfo=UTC)


def _certificate() -> tuple[x509.Certificate, ec.EllipticCurvePrivateKey]:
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
    return certificate, key


def _pem(certificate: x509.Certificate) -> str:
    return certificate.public_bytes(serialization.Encoding.PEM).decode("ascii")


class StubClient:
    """Клиент-заглушка маршрутов сертификатов песочницы."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.templates: list[TemplateImage] = []
        self.cert_files: set[str] = set()
        self.calls: list[str] = []

    def add(self, name: str, *, state: str = "running", image: str = "") -> SandboxInfo:
        info = SandboxInfo(name=name, agent="shell", state=state, image=image)
        self.infos[name] = info
        return info

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        self.calls.append(f"inspect:{name}")
        info = self.infos.get(name)
        if info is None:
            raise SbxError(
                "sbx.command_failed",
                {"args": ["inspect", name, "--format", "json"], "exitCode": 1},
                f"inspect {name} failed",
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
        return sorted(self.cert_files)

    def install_certificate_file(
        self,
        sandbox: str,
        file_name: str,
        pem: bytes,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        del on_output, pem
        self.calls.append(f"install:{sandbox}:{file_name}")
        self.cert_files.add(file_name)

    def update_ca_certificates(
        self, sandbox: str, *, on_output: OutputCallback | None = None
    ) -> None:
        self.calls.append(f"update:{sandbox}")
        if on_output is not None:
            on_output("stdout", "2 added, 0 removed")

    def remove_certificate_file(
        self,
        sandbox: str,
        file_name: str,
        *,
        on_output: OutputCallback | None = None,
    ) -> None:
        del on_output
        self.calls.append(f"remove:{sandbox}:{file_name}")
        self.cert_files.discard(file_name)

    def verify_certificate(
        self, sandbox: str, cert_pem: bytes, *, on_output: OutputCallback | None = None
    ) -> str:
        del on_output, cert_pem
        self.calls.append(f"verify:{sandbox}")
        return "/tmp/sbx-studio-verify.pem: OK\n"

    def certificate_in_store(
        self, sandbox: str, file_name: str, *, on_output: OutputCallback | None = None
    ) -> bool:
        del on_output
        return True

    def cancel_active(self) -> int:
        return 0

    def list_sandboxes(self, *, on_output: object = None) -> list[Any]:
        del on_output
        return []

    def __getattr__(self, item: str) -> Any:
        raise AttributeError(item)


class Harness:
    """Каркас API и часть сертификатов на заглушке клиента."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        with_client: bool = True,
        with_library: bool = True,
    ) -> None:
        self.stub = StubClient() if with_client else None
        data_dir = tmp_path / "data"
        self.settings = SettingsStore(data_dir / "settings.json")
        self.library = LibraryService(self.settings)
        if with_library:
            self.library.create_library(tmp_path / "lib", "Test library")
        scrubber = SecretScrubber()
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(data_dir),
            OperationHistory(data_dir),
            scrubber,
            cancel_grace=0.5,
        )
        self.state = AppState(
            version="0.1.0.dev0",
            config=AppConfig.create(data_dir=data_dir, port=PORT),
            settings=self.settings,
            auth=AuthService(BOOTSTRAP, scrubber=scrubber),
            scrubber=scrubber,
            policy=SecurityPolicy(port=PORT),
            port=PORT,
            started_at=utcnow(),
            webui_dir=data_dir / "webui",
        )
        client = cast(SbxApi, self.stub) if self.stub is not None else None
        self.part = build_certificates_part(engine=self.engine, client=client, library=self.library)
        versioned = APIRouter()
        versioned.include_router(self.part.router, prefix=PREFIX)
        self._client = TestClient(
            create_app(self.state, extra_routers=[versioned]),
            base_url=f"http://127.0.0.1:{PORT}",
        )
        self.http: TestClient = self._client

    def __enter__(self) -> Harness:
        self.http = self._client.__enter__()
        ticket = self.http.post(f"{PREFIX}/auth/tickets", headers=BOOTSTRAP_HEADERS).json()[
            "ticket"
        ]
        exchanged = self.http.post(
            f"{PREFIX}/auth/session",
            json={"ticket": ticket},
            headers=STATE_HEADER_ONLY,
        )
        assert exchanged.status_code == 204
        return self

    def __exit__(self, *exc: object) -> None:
        self._client.__exit__(*exc)


def wait_operation(h: Harness, operation_id: str, timeout: float = 5.0) -> Any:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        operation = h.engine.get(operation_id)
        if operation is not None and operation.status.value in {
            "succeeded",
            "failed",
            "interrupted",
        }:
            return operation
        time.sleep(0.02)
    raise AssertionError("operation never reached a terminal state")


def test_storage_crud_statuses_and_private_key(tmp_path: Path) -> None:
    cert, _key = _certificate()
    pem = _pem(cert)
    with Harness(tmp_path) as h:
        listed = h.http.get(f"{PREFIX}/certificates")
        assert listed.status_code == 200
        assert listed.json() == []

        invalid = h.http.post(
            f"{PREFIX}/certificates",
            json={"name": "bad_name", "content": pem},
            headers=STATE_HEADER_ONLY,
        )
        assert invalid.status_code == 400
        assert invalid.json()["error"]["code"] == "certificate.id_invalid"

        marker = "CONTRACT-KEY-MARKER-987"
        key_file = f"-----BEGIN PRIVATE KEY-----\n{marker}\n-----END PRIVATE KEY-----\n"
        blocked = h.http.post(
            f"{PREFIX}/certificates",
            json={"name": "leak", "content": key_file},
            headers=STATE_HEADER_ONLY,
        )
        assert blocked.status_code == 400
        assert blocked.json()["error"]["code"] == "certificate.private_key"
        assert marker not in blocked.text

        unreadable = h.http.post(
            f"{PREFIX}/certificates",
            json={"name": "junk", "content": "not a certificate"},
            headers=STATE_HEADER_ONLY,
        )
        assert unreadable.status_code == 400
        assert unreadable.json()["error"]["code"] == "certificate.unreadable"

        created = h.http.post(
            f"{PREFIX}/certificates",
            json={"name": "corp-ca", "content": pem},
            headers=STATE_HEADER_ONLY,
        )
        assert created.status_code == 201
        body = created.json()
        assert body["name"] == "corp-ca"
        assert body["pem"].startswith("-----BEGIN CERTIFICATE-----")
        assert body["chain"][0]["kind"] == "root"
        assert body["usedBy"] == {"images": [], "providers": []}
        assert body["problem"] is None
        assert body["expired"] is False

        duplicate = h.http.post(
            f"{PREFIX}/certificates",
            json={"name": "corp-ca", "content": pem},
            headers=STATE_HEADER_ONLY,
        )
        assert duplicate.status_code == 409
        assert duplicate.json()["error"]["code"] == "certificate.already_exists"

        read = h.http.get(f"{PREFIX}/certificates/corp-ca")
        assert read.status_code == 200
        assert read.json()["pem"] == body["pem"]

        deleted = h.http.delete(f"{PREFIX}/certificates/corp-ca", headers=STATE_HEADER_ONLY)
        assert deleted.status_code == 204
        missing = h.http.get(f"{PREFIX}/certificates/corp-ca")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "certificate.not_found"


def test_import_der_and_delete_in_use(tmp_path: Path) -> None:
    cert, _key = _certificate()
    der = cert.public_bytes(serialization.Encoding.DER)
    with Harness(tmp_path) as h:
        imported = h.http.post(
            f"{PREFIX}/certificates",
            json={"name": "der-ca", "content": der.decode("latin-1")},
            headers=STATE_HEADER_ONLY,
        )
        assert imported.status_code == 201
        assert imported.json()["chain"][0]["kind"] == "root"
        stored = h.library.current().root / "certs" / "der-ca.pem"
        assert "-----BEGIN CERTIFICATE-----" in stored.read_text(encoding="utf-8")

        images = h.library.current().root / "images"
        (images / "demo.yaml").write_text(
            "schema: 1\ntitle: Demo\nversion: '1.0.0'\nagent:\n  kind: shell\n"
            "certificates:\n  - der-ca\n",
            encoding="utf-8",
        )
        in_use = h.http.delete(f"{PREFIX}/certificates/der-ca", headers=STATE_HEADER_ONLY)
        assert in_use.status_code == 409
        error = in_use.json()["error"]
        assert error["code"] == "certificate.in_use"
        assert error["params"]["usedBy"] == "image:demo"

        (images / "demo.yaml").unlink()
        deleted = h.http.delete(f"{PREFIX}/certificates/der-ca", headers=STATE_HEADER_ONLY)
        assert deleted.status_code == 204


def test_sandbox_certificates_and_operations(tmp_path: Path) -> None:
    cert, _key = _certificate()
    with Harness(tmp_path) as h:
        assert h.stub is not None
        imported = h.http.post(
            f"{PREFIX}/certificates",
            json={"name": "corp-ca", "content": _pem(cert)},
            headers=STATE_HEADER_ONLY,
        )
        assert imported.status_code == 201
        images = h.library.current().root / "images"
        (images / "demo.yaml").write_text(
            "schema: 1\ntitle: Demo\nversion: '1.0.0'\nagent:\n  kind: shell\n"
            "certificates:\n  - corp-ca\n",
            encoding="utf-8",
        )
        h.stub.add("demo", state="running", image="docker.io/library/demo:1.0.0")
        h.stub.templates = [
            TemplateImage(
                repository="docker.io/library/demo",
                tag="1.0.0",
                digest="sha256:abc",
            )
        ]
        h.stub.cert_files = {"proxy-ca.pem", "sbx-studio-manual.crt"}

        listed = h.http.get(f"{PREFIX}/sandboxes/demo/certificates")
        assert listed.status_code == 200
        body = listed.json()
        assert [item["name"] for item in body["builtin"]] == ["corp-ca"]
        assert body["builtin"][0]["inImage"] is True
        assert body["builtin"][0]["temporary"] is False
        assert body["builtin"][0]["certificate"]["name"] == "corp-ca"
        assert [item["name"] for item in body["manual"]] == ["manual"]
        assert body["manual"][0]["temporary"] is True
        assert body["manual"][0]["inImage"] is False
        assert body["manual"][0]["certificate"] is None
        assert body["installedCount"] == 2

        installed = h.http.post(
            f"{PREFIX}/sandboxes/demo/certificates",
            json={"name": "corp-ca"},
            headers=STATE_HEADER_ONLY,
        )
        assert installed.status_code == 202
        operation = installed.json()
        assert operation["type"] == "cert.install"
        assert operation["object"] == "demo"
        assert operation["title"] == {
            "code": "op.cert.install",
            "params": {"name": "corp-ca", "sandbox": "demo"},
        }
        done = wait_operation(h, operation["id"])
        assert done.status.value == "succeeded"
        assert "sbx-studio-corp-ca.crt" in h.stub.cert_files

        uninstalled = h.http.delete(
            f"{PREFIX}/sandboxes/demo/certificates/corp-ca",
            headers=STATE_HEADER_ONLY,
        )
        assert uninstalled.status_code == 202
        operation = uninstalled.json()
        assert operation["type"] == "cert.uninstall"
        assert operation["object"] == "demo"
        assert operation["title"] == {
            "code": "op.cert.uninstall",
            "params": {"name": "corp-ca", "sandbox": "demo"},
        }
        done = wait_operation(h, operation["id"])
        assert done.status.value == "succeeded"
        assert "sbx-studio-corp-ca.crt" not in h.stub.cert_files


def test_sandbox_routes_404_and_503_without_client(tmp_path: Path) -> None:
    with Harness(tmp_path / "no-client", with_client=False) as h:
        assert h.http.get(f"{PREFIX}/certificates").status_code == 200
        assert h.http.get(f"{PREFIX}/sandboxes/demo/certificates").status_code == 503
        assert (
            h.http.get(f"{PREFIX}/sandboxes/demo/certificates").json()["error"]["code"]
            == "system.no_sbx"
        )
        installed = h.http.post(
            f"{PREFIX}/sandboxes/demo/certificates",
            json={"name": "corp-ca"},
            headers=STATE_HEADER_ONLY,
        )
        assert installed.status_code == 503
        assert installed.json()["error"]["code"] == "system.no_sbx"
        removed = h.http.delete(
            f"{PREFIX}/sandboxes/demo/certificates/corp-ca",
            headers=STATE_HEADER_ONLY,
        )
        assert removed.status_code == 503
        assert removed.json()["error"]["code"] == "system.no_sbx"

    with Harness(tmp_path / "missing-sandbox") as h:
        missing = h.http.get(f"{PREFIX}/sandboxes/ghost/certificates")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "sandbox.not_found"

    with Harness(tmp_path / "no-library", with_client=False, with_library=False) as h:
        response = h.http.get(f"{PREFIX}/certificates")
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "library.no_current"


def test_sandbox_certificate_list_manual_entries_are_sequences(tmp_path: Path) -> None:
    """Список manual содержит имена без префикса и расширения."""
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.add("demo", state="running")
        h.stub.cert_files = {"sbx-studio-alpha.crt", "sbx-studio-beta.crt", "proxy.pem"}
        body = h.http.get(f"{PREFIX}/sandboxes/demo/certificates").json()
        assert [item["name"] for item in body["manual"]] == ["alpha", "beta"]
        assert all(item["temporary"] is True for item in body["manual"])
        assert body["installedCount"] == 2
