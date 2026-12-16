"""Контракт маршрутов провайдеров: 200, 202, 404, 503 и отсутствие значений ключей."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, cast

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
from sbx_studio.app.config import AppConfig
from sbx_studio.app.providers_part import build_providers_part
from sbx_studio.app.state import AppState
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import (
    CustomSecretInfo,
    PolicyRule,
    PolicyRules,
    SandboxInfo,
    SecretsList,
    TemplateImage,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

BOOTSTRAP = "b" * 43
PORT = 8123
PREFIX = "/api/v1"
STATE_HEADER_ONLY = {STATE_HEADER: STATE_HEADER_VALUE}
BOOTSTRAP_HEADERS = {STATE_HEADER: STATE_HEADER_VALUE, BOOTSTRAP_HEADER: BOOTSTRAP}
MARKER = "SECRET-VALUE-MARKER-123456"


class StubClient:
    """Клиент-заглушка маршрутов провайдеров."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.templates: list[TemplateImage] = []
        self.config_text: dict[str, str | None] = {}
        self.secrets: list[CustomSecretInfo] = []
        self.env_vars: dict[str, set[str]] = {}
        self.models_lines: list[str] = []
        self.rules: list[PolicyRule] = []
        self.calls: list[str] = []

    def add(self, name: str, *, state: str = "running") -> SandboxInfo:
        info = SandboxInfo(
            name=name,
            agent="shell",
            state=state,
            image="docker.io/library/opencode:0.1.0",
        )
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

    def list_secrets(self, sandbox: str | None = None, *, on_output: object = None) -> SecretsList:
        del sandbox, on_output
        return SecretsList(custom_secrets=list(self.secrets))

    def read_agent_config(self, sandbox: str, *, on_output: object = None) -> str | None:
        del on_output
        self.calls.append(f"read_agent_config:{sandbox}")
        return self.config_text.get(sandbox)

    def write_agent_config(self, sandbox: str, content: bytes, *, on_output: object = None) -> None:
        del on_output
        self.calls.append(f"write_agent_config:{sandbox}")
        self.config_text[sandbox] = content.decode("utf-8")

    def remove_agent_config(self, sandbox: str, *, on_output: object = None) -> None:
        del on_output
        self.calls.append(f"remove_agent_config:{sandbox}")
        self.config_text[sandbox] = None

    def sandbox_has_env(self, sandbox: str, env: str, *, on_output: object = None) -> bool:
        del on_output
        self.calls.append(f"sandbox_has_env:{sandbox}:{env}")
        return env in self.env_vars.get(sandbox, set())

    def policy_list(self, *, on_output: object = None) -> PolicyRules:
        del on_output
        return PolicyRules(rules=[rule.model_copy(deep=True) for rule in self.rules])

    def policy_allow(
        self,
        resources: Any,
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str:
        del protocol
        items = [resources] if isinstance(resources, str) else list(resources)
        self.rules.append(
            PolicyRule(
                id="added",
                resource_type="network",
                decision="allow",
                resources=items,
                sandbox_id=sandbox,
                editable=True,
            )
        )
        return "Added network allow rule"

    def agent_models(self, sandbox: str, *, on_output: object = None) -> list[str]:
        del sandbox, on_output
        return list(self.models_lines)

    def stop_agent_server(self, sandbox: str, *, on_output: object = None) -> None:
        del sandbox, on_output

    def wake_agent(self, sandbox: str, *, on_output: object = None) -> None:
        del sandbox, on_output

    def cancel_active(self) -> int:
        return 0


def _write_provider(library: LibraryService, name: str = "corp") -> None:
    path = library.current().root / "providers" / f"{name}.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(
            [
                "schema: 1",
                "title: Corp Cloud",
                "endpoint: https://ai.corp.example/v1",
                "auth:",
                "  secret:",
                "    host: ai.corp.example",
                "    env: CORP_API_KEY",
                "models:",
                "  - id: corp-model-1",
                "    title: Corp Model",
                "    context: 8192",
                "    output: 2048",
                "defaultModel: corp-model-1",
            ]
        )
        + "\n",
        encoding="utf-8",
    )


def _write_image(library: LibraryService, name: str, *, provider: str) -> None:
    path = library.current().root / "images" / f"{name}.yaml"
    path.write_text(
        "\n".join(
            [
                "schema: 1",
                "title: Corp Agent",
                'version: "1.0.0"',
                "agent:",
                "  kind: opencode",
                f"provider: {provider}",
            ]
        )
        + "\n",
        encoding="utf-8",
    )


class Harness:
    """Каркас API и часть провайдеров на заглушке клиента."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        with_client: bool = True,
        with_library: bool = True,
        with_provider: bool = True,
    ) -> None:
        self.stub = StubClient() if with_client else None
        data_dir = tmp_path / "data"
        self.settings = SettingsStore(data_dir / "settings.json")
        self.library = LibraryService(self.settings)
        if with_library:
            self.library.create_library(tmp_path / "lib", "Test library")
            if with_provider:
                _write_provider(self.library)
                _write_image(self.library, "corpimg", provider="corp")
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
        self.part = build_providers_part(engine=self.engine, client=client, library=self.library)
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


def test_providers_routes_and_no_secret_values(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        h.stub.secrets = [
            CustomSecretInfo(
                scope="global",
                targets=["ai.corp.example"],
                env="CORP_API_KEY",
                placeholder="hidden-placeholder",
                value=MARKER,
            )
        ]
        h.stub.add("demo")
        h.stub.templates = [
            TemplateImage(
                repository="docker.io/library/opencode",
                tag="0.1.0",
                digest="sha256:template",
            )
        ]
        h.stub.config_text["demo"] = None
        h.stub.env_vars["demo"] = {"CORP_API_KEY"}
        h.stub.models_lines = ["corp/corp-model-1"]

        listed = h.http.get(f"{PREFIX}/providers")
        assert listed.status_code == 200
        body = listed.json()
        assert [item["name"] for item in body] == ["corp"]
        provider = body[0]
        assert provider["title"] == "Corp Cloud"
        assert provider["endpoint"] == "https://ai.corp.example/v1"
        assert provider["local"] is False
        assert provider["secretEnv"] == "CORP_API_KEY"
        assert provider["keyPresent"] is True
        assert provider["defaultModel"] == "corp-model-1"
        assert provider["models"] == [
            {
                "id": "corp-model-1",
                "title": "Corp Model",
                "context": 8192,
                "output": 2048,
            }
        ]
        assert provider["images"] == ["corpimg"]
        assert provider["certificates"] == []
        assert MARKER not in listed.text

        detail = h.http.get(f"{PREFIX}/sandboxes/demo/provider")
        assert detail.status_code == 200
        view = detail.json()
        assert view["current"] is None
        assert view["image"] is None
        assert view["candidates"] == ["corp"]
        assert view["agentSupported"] is True
        assert view["configBroken"] is False
        assert MARKER not in detail.text

        switched = h.http.post(
            f"{PREFIX}/sandboxes/demo/provider",
            json={"name": "corp"},
            headers=STATE_HEADER_ONLY,
        )
        assert switched.status_code == 202
        operation = switched.json()
        assert operation["type"] == "provider.switch"
        assert operation["object"] == "demo"
        assert operation["queueClass"] == "sandbox:demo"
        assert operation["title"] == {
            "code": "op.provider.switch",
            "params": {"name": "corp", "sandbox": "demo"},
        }
        done = wait_operation(h, operation["id"])
        assert done.status.value == "succeeded"
        assert MARKER not in switched.text
        assert MARKER not in h.http.get(f"{PREFIX}/providers").text
        assert MARKER not in h.http.get(f"{PREFIX}/sandboxes/demo/provider").text
        assert h.stub.config_text["demo"] is not None
        assert "CORP_API_KEY" in h.stub.config_text["demo"]
        assert MARKER not in "".join(h.stub.calls)


def test_providers_404_unknown_sandbox_and_unknown_provider(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        assert h.stub is not None
        missing = h.http.get(f"{PREFIX}/sandboxes/ghost/provider")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "sandbox.not_found"
        assert missing.json()["error"]["params"] == {"name": "ghost"}

        h.stub.add("demo")
        h.stub.templates = [
            TemplateImage(
                repository="docker.io/library/opencode",
                tag="0.1.0",
                digest="sha256:template",
            )
        ]
        h.stub.config_text["demo"] = None
        switched = h.http.post(
            f"{PREFIX}/sandboxes/demo/provider",
            json={"name": "ghost"},
            headers=STATE_HEADER_ONLY,
        )
        assert switched.status_code == 202
        done = wait_operation(h, switched.json()["id"])
        assert done.status.value == "failed"
        assert done.error is not None
        assert done.error.code == "provider.not_found"
        assert done.error.params == {"value": "ghost"}


def test_providers_503_without_client_and_list_still_works(tmp_path: Path) -> None:
    with Harness(tmp_path, with_client=False) as h:
        listed = h.http.get(f"{PREFIX}/providers")
        assert listed.status_code == 200
        body = listed.json()
        assert body[0]["keyPresent"] is None
        assert body[0]["secretEnv"] == "CORP_API_KEY"

        detail = h.http.get(f"{PREFIX}/sandboxes/demo/provider")
        assert detail.status_code == 503
        assert detail.json()["error"]["code"] == "system.no_sbx"

        switched = h.http.post(
            f"{PREFIX}/sandboxes/demo/provider",
            json={"name": "corp"},
            headers=STATE_HEADER_ONLY,
        )
        assert switched.status_code == 503
        assert switched.json()["error"]["code"] == "system.no_sbx"


def test_provider_document_read_and_write(tmp_path: Path) -> None:
    with Harness(tmp_path) as h:
        read = h.http.get(f"{PREFIX}/providers/corp")
        assert read.status_code == 200
        envelope = read.json()
        assert envelope["document"] == {
            "schema": 1,
            "title": "Corp Cloud",
            "endpoint": "https://ai.corp.example/v1",
            "local": False,
            "auth": {
                "secret": {"host": "ai.corp.example", "env": "CORP_API_KEY"},
                "header": None,
            },
            "network": {"groups": [], "hostServices": []},
            "certificates": [],
            "models": [
                {
                    "id": "corp-model-1",
                    "title": "Corp Model",
                    "context": 8192,
                    "output": 2048,
                }
            ],
            "defaultModel": "corp-model-1",
            "agent": None,
        }
        assert envelope["hash"]
        assert envelope["modifiedAt"].endswith("Z")
        assert "warnings" not in envelope

        document = envelope["document"]
        document["title"] = "Corp Cloud Updated"
        document["models"].append(
            {"id": "corp-model-2", "title": None, "context": None, "output": None}
        )
        saved = h.http.put(
            f"{PREFIX}/providers/corp",
            json={"document": document, "baseHash": envelope["hash"]},
            headers=STATE_HEADER_ONLY,
        )
        assert saved.status_code == 200
        body = saved.json()
        assert body["document"]["title"] == "Corp Cloud Updated"
        assert [item["id"] for item in body["document"]["models"]] == [
            "corp-model-1",
            "corp-model-2",
        ]
        assert body["hash"] != envelope["hash"]
        listed = h.http.get(f"{PREFIX}/providers").json()
        assert listed[0]["title"] == "Corp Cloud Updated"
        assert [item["id"] for item in listed[0]["models"]] == ["corp-model-1", "corp-model-2"]

        stale = h.http.put(
            f"{PREFIX}/providers/corp",
            json={"document": document, "baseHash": envelope["hash"]},
            headers=STATE_HEADER_ONLY,
        )
        assert stale.status_code == 409
        assert stale.json()["error"]["code"] == "library.file_changed"


def test_provider_document_create_validation_and_not_found(tmp_path: Path) -> None:
    with Harness(tmp_path, with_provider=False) as h:
        missing = h.http.get(f"{PREFIX}/providers/ghost")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "provider.not_found"
        assert missing.json()["error"]["params"] == {"value": "ghost"}

        document: dict[str, Any] = {
            "schema": 1,
            "title": "New Provider",
            "endpoint": "https://new.example.test/v1",
            "auth": {"secret": {"host": "new.example.test", "env": "NEW_API_KEY"}},
            "models": [{"id": "new-model", "context": 8192, "output": 2048}],
            "defaultModel": "new-model",
        }
        created = h.http.put(
            f"{PREFIX}/providers/new-provider",
            json={"document": document},
            headers=STATE_HEADER_ONLY,
        )
        assert created.status_code == 200
        created_body = created.json()
        assert created_body["document"]["title"] == "New Provider"
        file = tmp_path / "lib" / "providers" / "new-provider.yaml"
        assert file.is_file()
        assert "New Provider" in file.read_text("utf-8")
        listed = h.http.get(f"{PREFIX}/providers").json()
        assert [item["name"] for item in listed] == ["new-provider"]

        # Существующий файл без baseHash: конфликт, как у образов
        no_hash = h.http.put(
            f"{PREFIX}/providers/new-provider",
            json={"document": document},
            headers=STATE_HEADER_ONLY,
        )
        assert no_hash.status_code == 409
        assert no_hash.json()["error"]["code"] == "library.file_changed"

        invalid = {**document, "title": ""}
        rejected = h.http.put(
            f"{PREFIX}/providers/new-provider",
            json={"document": invalid, "baseHash": created_body["hash"]},
            headers=STATE_HEADER_ONLY,
        )
        assert rejected.status_code == 400
        error = rejected.json()["error"]
        assert error["code"] == "library.validation_failed"
        assert any(detail["key"] == "title" for detail in error["details"])

        missing_endpoint = dict(document)
        missing_endpoint.pop("endpoint")
        rejected_endpoint = h.http.put(
            f"{PREFIX}/providers/new-provider",
            json={"document": missing_endpoint, "baseHash": created_body["hash"]},
            headers=STATE_HEADER_ONLY,
        )
        assert rejected_endpoint.status_code == 400
        error = rejected_endpoint.json()["error"]
        assert error["code"] == "library.validation_failed"
        assert any(
            detail["key"] == "endpoint" and detail["code"] == "schema.field_required"
            for detail in error["details"]
        )

        mismatch = {**document, "name": "other-provider"}
        rejected_name = h.http.put(
            f"{PREFIX}/providers/new-provider",
            json={"document": mismatch, "baseHash": created_body["hash"]},
            headers=STATE_HEADER_ONLY,
        )
        assert rejected_name.status_code == 400
        assert rejected_name.json()["error"]["code"] == "provider.name_invalid"

        bad_name = h.http.get(f"{PREFIX}/providers/bad%20name")
        assert bad_name.status_code == 400
        assert bad_name.json()["error"]["code"] == "provider.name_invalid"


def test_provider_document_works_without_sbx_client(tmp_path: Path) -> None:
    with Harness(tmp_path, with_client=False) as h:
        read = h.http.get(f"{PREFIX}/providers/corp")
        assert read.status_code == 200
        envelope = read.json()
        document = envelope["document"]
        document["title"] = "Corp Without SbX"
        saved = h.http.put(
            f"{PREFIX}/providers/corp",
            json={"document": document, "baseHash": envelope["hash"]},
            headers=STATE_HEADER_ONLY,
        )
        assert saved.status_code == 200
        assert saved.json()["document"]["title"] == "Corp Without SbX"
        created = h.http.put(
            f"{PREFIX}/providers/offline",
            json={
                "document": {
                    "schema": 1,
                    "title": "Offline",
                    "endpoint": "http://localhost:9999/v1",
                    "local": True,
                }
            },
            headers=STATE_HEADER_ONLY,
        )
        assert created.status_code == 200
