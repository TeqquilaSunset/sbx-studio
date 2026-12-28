"""Автотест с маркером ключа реестра в операциях хранилищ (FR-SEC-09, NFR-SEC-07).

Ключ читается из хранилища ОС и передаётся клиенту только аргументом;
поддельный клиент повторяет его в техническом тексте и параметрах ошибки
(худший случай). Маркера нет ни в параметрах операции, ни в её ошибке,
истории, журнале, событиях шины и файлах. После операции и запроса каталога
значение забыто фильтром сокрытия.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from unit.distribution.fakes import add_image
from unit.profiles.fakes import FakeCredentials

from sbx_studio.api.app import create_app
from sbx_studio.api.security import (
    BOOTSTRAP_HEADER,
    STATE_HEADER,
    STATE_HEADER_VALUE,
    SecurityPolicy,
)
from sbx_studio.app.auth import AuthService
from sbx_studio.app.config import AppConfig
from sbx_studio.app.state import AppState
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.platform.credentials import registry_password_key
from sbx_studio.registry.operations import RegistryOperations
from sbx_studio.registry.publications import PublicationStore
from sbx_studio.sbx.models import ClientVersion, TemplateImage, VersionInfo
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

MARKER = "store-ops-secret-MARKER-9876543210abcdef"
BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"


class FakeSbx:
    """Минимальный клиент sbx: шаблон есть, тар сохраняется, загрузка без записи."""

    def __init__(self) -> None:
        self.templates = [
            TemplateImage(
                id="sha256:aaa",
                repository="docker.io/library/opencode",
                tag="0.1.0",
                digest="sha256:aaa",
            )
        ]
        self.events: list[str] = []

    def list_all_templates(self, *, on_output: Any = None) -> list[TemplateImage]:
        del on_output
        return list(self.templates)

    def create_from_template(
        self,
        sandbox: str,
        reference: str,
        *,
        template_pull: str = "never",
        env_extra: dict[str, str] | None = None,
        on_output: Any = None,
    ) -> None:
        del template_pull, env_extra, on_output
        self.events.append(f"create:{sandbox}:{reference}")

    def stop_sandbox(self, name: str, *, on_output: Any = None) -> None:
        del name, on_output

    def template_save(
        self,
        sandbox: str,
        tag: str,
        *,
        output: str | None = None,
        on_output: Any = None,
    ) -> str:
        del sandbox, on_output
        if output is not None:
            Path(output).write_bytes(b"marker-tar")
        self.events.append(f"save:{tag}")
        return f"docker.io/library/{tag}"

    def remove_sandbox(self, name: str, *, on_output: Any = None) -> None:
        del name, on_output

    def template_load(self, tar: str, *, on_output: Any = None) -> None:
        del tar, on_output

    def version(self, *, on_output: Any = None) -> VersionInfo:
        del on_output
        return VersionInfo(client=ClientVersion(version="v0.56.0"))

    def cancel_active(self) -> int:
        return 0


class LeakingClient:
    """Клиент хранилища, который повторяет маркер в ошибке (худший случай)."""

    def __init__(self) -> None:
        self.passwords: list[str | None] = []
        self.closed = 0

    def _error(self) -> CodeError:
        return CodeError(
            ErrorBody(
                code="store.transfer_failed",
                params={"token": MARKER, "operation": "transfer"},
                technical=f"transfer failed for password {MARKER}",
                hints=["store.hint.check_credentials"],
            )
        )

    async def aclose(self) -> None:
        self.closed += 1

    async def check_steps(self) -> Any:
        raise self._error()

    async def list_releases(self, *, is_cancelled: Any = None, on_progress: Any = None) -> Any:
        del is_cancelled, on_progress
        raise self._error()

    async def tag_exists(self, image: str, version: str) -> bool:
        del image, version
        return False

    async def head(self, image: str, version: str) -> Any:
        del image, version
        raise self._error()

    async def publish(self, *args: Any, **kwargs: Any) -> Any:
        del args, kwargs
        raise self._error()

    async def fetch(self, *args: Any, **kwargs: Any) -> Any:
        del args, kwargs
        raise self._error()

    async def get_manifest_digest(self, image: str, version: str) -> str | None:
        del image, version
        return "sha256:" + "a" * 64


def _setup(
    tmp_path: Path,
) -> tuple[RegistryOperations, OperationEngine, EventBus, SecretScrubber, Any]:
    scrubber = SecretScrubber()
    bus = EventBus()
    engine = OperationEngine(
        bus,
        OperationLogs(tmp_path / "ops"),
        OperationHistory(tmp_path / "ops", scrubber=scrubber),
        scrubber,
        cancel_grace=2.0,
    )
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib", "Test")
    add_image(library, "dotnet10", "1.0.0")
    document = {
        "schema": 1,
        "title": "Corp Nexus",
        "kind": "oci",
        "endpoint": "nexus.corp.local:8443",
        "namespace": "sbx",
        "auth": {"method": "credentials", "username": "deploy"},
    }
    library.current().write_document("store", "corp", document, None)
    credentials = FakeCredentials()
    credentials.data[registry_password_key("corp")] = MARKER
    sbx = FakeSbx()
    client = LeakingClient()

    def factory(store: Any, password: str | None, ca_file: Path | None) -> LeakingClient:
        del store, ca_file
        client.passwords.append(password)
        return client

    operations = RegistryOperations(
        engine,
        library,
        object(),
        PublicationStore(tmp_path / "data"),
        credentials=credentials,
        client_provider=lambda: cast(Any, sbx),
        scrubber=scrubber,
        data_dir=tmp_path / "data",
        store_client_factory=factory,
    )
    return operations, engine, bus, scrubber, client


def _assert_marker_absent_in_tree(root: Path) -> None:
    for path in root.rglob("*"):
        if path.is_file():
            content = path.read_text(encoding="utf-8", errors="replace")
            assert MARKER not in content, path


async def _wait(engine: OperationEngine, op_id: str) -> Any:
    final = await engine.wait_terminal(op_id)
    assert final.status in {
        OperationStatus.SUCCEEDED,
        OperationStatus.FAILED,
        OperationStatus.INTERRUPTED,
    }
    return final


async def test_marker_absent_from_store_operations_history_logs_and_events(
    tmp_path: Path,
) -> None:
    operations, engine, bus, scrubber, client = _setup(tmp_path)
    subscription = bus.subscribe()
    seen: list[str] = []

    def collect() -> None:
        while not subscription.queue.empty():
            envelope = subscription.queue.get_nowait()
            seen.append(envelope.model_dump_json(by_alias=True))

    # check: ошибка клиента с маркером
    check = operations.submit_check("corp")
    check_final = await _wait(engine, check.id)
    assert check_final.status is OperationStatus.FAILED
    assert check_final.params is None
    assert check_final.error is not None
    assert MARKER not in check_final.model_dump_json()

    # publish: ошибка на шаге upload
    image = await operations.submit_publish("corp", "opencode")
    publish_final = await _wait(engine, image.id)
    assert publish_final.status is OperationStatus.FAILED
    assert publish_final.params is None
    assert publish_final.error is not None
    assert MARKER not in publish_final.model_dump_json()

    # fetch: ошибка скачивания
    fetch = await operations.submit_fetch("corp", "dotnet10", "1.0.0")
    fetch_final = await _wait(engine, fetch.id)
    assert fetch_final.status is OperationStatus.FAILED
    assert fetch_final.params is None
    assert fetch_final.error is not None
    assert MARKER not in fetch_final.model_dump_json()

    collect()
    assert seen
    assert all(MARKER not in envelope for envelope in seen)
    assert scrubber.contains_registered(MARKER) is False
    assert client.passwords and all(password == MARKER for password in client.passwords)
    assert len(client.passwords) >= 4  # submit + handler для publish/fetch/check
    _assert_marker_absent_in_tree(tmp_path / "ops")
    _assert_marker_absent_in_tree(tmp_path / "data")
    _assert_marker_absent_in_tree(tmp_path / "lib")


async def test_marker_absent_from_catalog_error_and_scrubber_forgotten(tmp_path: Path) -> None:
    operations, _engine, _bus, scrubber, client = _setup(tmp_path)

    with pytest.raises(CodeError) as caught:
        await operations.catalog("corp")

    body = caught.value.body
    assert body.code == "store.transfer_failed"
    assert MARKER not in body.model_dump_json()
    assert MARKER not in str(caught.value)
    assert body.params.get("token") == "***"
    assert client.passwords == [MARKER]
    assert scrubber.contains_registered(MARKER) is False


async def test_marker_absent_from_catalog_http_error(tmp_path: Path) -> None:
    """Тот же каталог через API: маркера нет в теле ошибки и в файлах."""
    data_dir = tmp_path / "served-data"
    data_dir.mkdir()
    scrubber_api = SecretScrubber()
    state = AppState(
        version="0.1.0.dev0",
        config=AppConfig.create(data_dir=data_dir),
        settings=SettingsStore(data_dir / "settings.json"),
        auth=AuthService(BOOTSTRAP, scrubber=scrubber_api),
        scrubber=scrubber_api,
        policy=SecurityPolicy(port=PORT),
        port=PORT,
        started_at=utcnow(),
        webui_dir=data_dir / "webui",
    )
    # Приложение хранилищ с настоящей службой и операциями поверх той же библиотеки.
    from sbx_studio.app.stores_part import build_stores_part
    from sbx_studio.events.bus import EventBus as _Bus
    from sbx_studio.ops.engine import OperationEngine as _Engine
    from sbx_studio.ops.history import OperationHistory as _History
    from sbx_studio.ops.logs import OperationLogs as _Logs

    engine = _Engine(_Bus(), _Logs(data_dir / "ops"), _History(data_dir / "ops"), scrubber_api)
    settings = SettingsStore(data_dir / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "api-lib", "API")
    library.current().write_document(
        "store",
        "corp",
        {
            "schema": 1,
            "title": "Corp Nexus",
            "kind": "oci",
            "endpoint": "nexus.corp.local:8443",
            "namespace": "sbx",
            "auth": {"method": "credentials", "username": "deploy"},
        },
        None,
    )
    credentials = FakeCredentials()
    credentials.data[registry_password_key("corp")] = MARKER
    part = build_stores_part(
        library,
        engine=engine,
        data_dir=data_dir,
        credentials=credentials,
        scrubber=scrubber_api,
        store_client_factory=lambda *_args: LeakingClient(),
    )
    app = create_app(state, extra_routers=[_routed(part.router)])
    with TestClient(app, base_url=f"http://127.0.0.1:{PORT}") as http:
        headers = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
        ticket = http.post(f"{PREFIX}/auth/tickets", headers=headers).json()["ticket"]
        assert (
            http.post(
                f"{PREFIX}/auth/session",
                json={"ticket": ticket},
                headers={STATE_HEADER: STATE_HEADER_VALUE},
            ).status_code
            == 204
        )
        response = http.get(
            f"{PREFIX}/stores/corp/catalog",
            headers={STATE_HEADER: STATE_HEADER_VALUE},
        )
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "store.transfer_failed"
    assert MARKER not in response.text
    assert scrubber_api.contains_registered(MARKER) is False
    _assert_marker_absent_in_tree(data_dir)


def _routed(router: Any) -> Any:
    from fastapi import APIRouter

    versioned = APIRouter()
    versioned.include_router(router, prefix=PREFIX)
    return versioned
