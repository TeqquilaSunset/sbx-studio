"""Контракт чтения моделей: 200 с форматом и existing, 404/409/503 с кодами (FR-PRV-03)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.providers import build_providers_router
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.providers.service import ProviderService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import SandboxProbeResult
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import SandboxInfo
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

PREFIX = "/api/v1"
FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "sbx"


class StubClient:
    """Клиент-заглушка: песочницы и готовый исход запроса из песочницы."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.probe_result: SandboxProbeResult = SandboxProbeResult(
            exit_code=0, http_code=200, body=""
        )

    def add_sandbox(self, name: str, *, state: str = "running") -> None:
        self.infos[name] = SandboxInfo(id=f"id-{name}", name=name, state=state)

    def inspect(self, name: str, *, on_output: Any = None) -> SandboxInfo:
        del on_output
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

    def sandbox_key_probe(
        self,
        sandbox: str,
        *,
        url: str,
        header: str | None,
        env: str | None,
        with_body: bool,
        on_output: Any = None,
    ) -> SandboxProbeResult:
        del sandbox, on_output
        assert with_body is True
        return self.probe_result

    def cancel_active(self) -> int:
        return 0


class Harness:
    """Приложение с роутером провайдеров на временном каталоге."""

    def __init__(self, tmp_path: Path, *, client: SbxApi | None, demo: bool = False) -> None:
        self.data_dir = tmp_path / "data"
        self.data_dir.mkdir(parents=True)
        self.settings = SettingsStore(self.data_dir / "settings.json")
        self.library = LibraryService(self.settings)
        self.library.create_library(tmp_path / "lib")
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(self.data_dir),
            OperationHistory(self.data_dir),
            SecretScrubber(),
            cancel_grace=1.0,
        )
        self.service = ProviderService(
            engine=self.engine, library=self.library, client=client, demo=demo
        )
        app = FastAPI()
        install_error_handlers(app)
        app.include_router(build_providers_router(self.service), prefix=PREFIX)
        self.client = TestClient(app)

    def __enter__(self) -> Harness:
        self.client.__enter__()
        return self

    def __exit__(self, *exc: object) -> None:
        self.client.__exit__(*exc)

    def write_provider(self, name: str, *, env: str = "CORP_API_KEY") -> None:
        path = self.library.current().root / "providers" / f"{name}.yaml"
        path.parent.mkdir(parents=True, exist_ok=True)
        lines = [
            "schema: 1",
            "title: Corp",
            "endpoint: https://corp.example.test/v1",
            "auth:",
            "  secret:",
            f"    env: {env}",
            "models:",
            "  - id: corp-model-1",
            "    title: Corp 1",
        ]
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _openai_body() -> str:
    return json.dumps(
        {"data": [{"id": "new-1", "owned_by": "corp"}, {"id": "corp-model-1", "owned_by": "corp"}]}
    )


def test_models_fetch_200_with_format_and_existing(tmp_path: Path) -> None:
    stub = StubClient()
    stub.add_sandbox("demo")
    stub.probe_result = SandboxProbeResult(exit_code=0, http_code=200, body=_openai_body())
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        h.write_provider("corp")

        response = h.client.post(f"{PREFIX}/providers/corp/models/fetch", json={"sandbox": "demo"})
        assert response.status_code == 200
        body = response.json()
        assert body["format"] == "openai"
        assert body["endpoint"] == "https://corp.example.test/v1/models"
        assert body["models"] == [
            {"id": "new-1", "ownedBy": "corp"},
            {"id": "corp-model-1", "ownedBy": "corp"},
        ]
        # Существующие записи перечислены отдельно: интерфейс ничего не затирает.
        assert body["existing"] == ["corp-model-1"]


def test_models_fetch_formats(tmp_path: Path) -> None:
    stub = StubClient()
    stub.add_sandbox("demo")
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        h.write_provider("corp")

        stub.probe_result = SandboxProbeResult(
            exit_code=0, http_code=200, body=json.dumps({"models": [{"name": "llama3"}]})
        )
        ollama = h.client.post(f"{PREFIX}/providers/corp/models/fetch", json={"sandbox": "demo"})
        assert ollama.status_code == 200
        assert ollama.json()["format"] == "ollama"
        assert [m["id"] for m in ollama.json()["models"]] == ["llama3"]

        stub.probe_result = SandboxProbeResult(
            exit_code=0, http_code=200, body=json.dumps(["alpha", "beta"])
        )
        listing = h.client.post(f"{PREFIX}/providers/corp/models/fetch", json={"sandbox": "demo"})
        assert listing.status_code == 200
        assert listing.json()["format"] == "list"


def test_models_fetch_errors_404_409(tmp_path: Path) -> None:
    stub = StubClient()
    stub.add_sandbox("demo")
    stub.add_sandbox("stopped", state="stopped")
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        h.write_provider("corp")

        missing_provider = h.client.post(
            f"{PREFIX}/providers/ghost/models/fetch", json={"sandbox": "demo"}
        )
        assert missing_provider.status_code == 404
        assert missing_provider.json()["error"]["code"] == "provider.not_found"

        missing_sandbox = h.client.post(
            f"{PREFIX}/providers/corp/models/fetch", json={"sandbox": "ghost"}
        )
        assert missing_sandbox.status_code == 404
        assert missing_sandbox.json()["error"]["code"] == "sandbox.not_found"

        not_running = h.client.post(
            f"{PREFIX}/providers/corp/models/fetch", json={"sandbox": "stopped"}
        )
        assert not_running.status_code == 409
        error = not_running.json()["error"]
        assert error["code"] == "models.sandbox_not_running"
        assert error["params"] == {"name": "stopped", "state": "stopped"}

        stub.probe_result = SandboxProbeResult(exit_code=0, http_code=401, body="denied")
        denied = h.client.post(f"{PREFIX}/providers/corp/models/fetch", json={"sandbox": "demo"})
        assert denied.status_code == 409
        assert denied.json()["error"]["code"] == "models.request_failed"
        assert denied.json()["error"]["params"] == {"httpCode": 401}

        stub.probe_result = SandboxProbeResult(exit_code=0, http_code=200, body="<html/>")
        broken = h.client.post(f"{PREFIX}/providers/corp/models/fetch", json={"sandbox": "demo"})
        assert broken.status_code == 409
        assert broken.json()["error"]["code"] == "models.unparsable"

        stub.probe_result = SandboxProbeResult(exit_code=4, http_code=None, body=None)
        no_curl = h.client.post(f"{PREFIX}/providers/corp/models/fetch", json={"sandbox": "demo"})
        assert no_curl.status_code == 409
        assert no_curl.json()["error"]["code"] == "models.no_curl"


def test_models_fetch_without_client_503(tmp_path: Path) -> None:
    with Harness(tmp_path, client=None) as h:
        response = h.client.post(f"{PREFIX}/providers/corp/models/fetch", json={"sandbox": "demo"})
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"


def test_models_fetch_demo_answers_from_document(tmp_path: Path) -> None:
    """Демо: модели документа плюс demo-model-a/b, existing — документ, format openai."""
    with Harness(tmp_path, client=cast(SbxApi, FakeSbx(RecordStore(FIXTURES))), demo=True) as h:
        h.write_provider("corp")

        response = h.client.post(
            f"{PREFIX}/providers/corp/models/fetch", json={"sandbox": "demo-tls"}
        )
        assert response.status_code == 200
        body = response.json()
        assert body["format"] == "openai"
        assert [m["id"] for m in body["models"]] == [
            "corp-model-1",
            "demo-model-a",
            "demo-model-b",
        ]
        assert body["existing"] == ["corp-model-1"]
