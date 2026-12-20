"""Контракт маршрутов источников ключа, сервисных ключей, OAuth и импорта.

Статусы и коды: 202 с типом и заголовком операции, 400/409 по группам кодов
``secret_sources``; чтения каталога сервисов и окружения работают без клиента
(``stored: null``); значения ключей в ответах, журнале и файлах отсутствуют.
"""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.secrets import build_secrets_router
from sbx_studio.app.secrets_part import provider_env_index
from sbx_studio.environment.key_check import KeyCheckService
from sbx_studio.environment.operations import SecretService
from sbx_studio.environment.secret_oauth import OauthPty, OauthSource
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.secrets import CustomSecretSpec, ServiceSecretSpec
from sbx_studio.sbx.models import CustomSecretInfo, SecretInfo, SecretsList
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

PREFIX = "/api/v1"
MARKER = "sk-contract-MARKER-1234567890abcdef"
OAUTH_URL = "https://accounts.example.com/authorize?state=contract"

PROVIDER_YAML = """\
schema: 1
title: Contract Cloud
endpoint: https://api.contract-cloud.test/v1
auth:
  secret:
    env: OPENAI_API_KEY
models:
  - id: contract-large
"""


class StubClient:
    """Заглушка клиента: списки в памяти, сбои записи по имени переменной."""

    def __init__(self) -> None:
        self.services: list[SecretInfo] = []
        self.custom: list[CustomSecretInfo] = []
        self.service_calls: list[tuple[ServiceSecretSpec, str | None]] = []
        self.custom_calls: list[tuple[CustomSecretSpec, str | None]] = []

    def list_secrets(self, sandbox: str | None = None, *, on_output: object = None) -> SecretsList:
        del on_output
        return SecretsList(secrets=list(self.services), custom_secrets=list(self.custom))

    def set_service_secret(
        self, spec: ServiceSecretSpec, value: str | None, *, on_output: object = None
    ) -> None:
        self.service_calls.append((spec, value))
        self.services = [item for item in self.services if item.name != spec.service]
        self.services.append(SecretInfo(scope="global", type="service", name=spec.service))

    def set_custom_secret(
        self, spec: CustomSecretSpec, value: str | None, *, on_output: object = None
    ) -> list[CustomSecretInfo]:
        self.custom_calls.append((spec, value))
        item = CustomSecretInfo(
            scope="global",
            targets=list(spec.hosts),
            env=spec.env,
            placeholder="generated",
            value="(stored)",
        )
        self.custom = [c for c in self.custom if not (c.env == item.env and c.scope == "global")]
        self.custom.append(item)
        return [item.model_copy(deep=True)]

    def cancel_active(self) -> int:
        return 0


class Harness:
    """Приложение с маршрутом ключей, окружением-инъекцией и библиотекой."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        client: SbxApi | None,
        environ: dict[str, str] | None = None,
        with_provider: bool = False,
    ) -> None:
        self.data_dir = tmp_path / "data"
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.settings = SettingsStore(self.data_dir / "settings.json")
        self.library = LibraryService(self.settings)
        self.library.create_library(tmp_path / "lib")
        bound = self.library.current()
        if with_provider:
            providers_dir = bound.root / "providers"
            providers_dir.mkdir(parents=True, exist_ok=True)
            (providers_dir / "contract-cloud.yaml").write_text(PROVIDER_YAML, encoding="utf-8")
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(self.data_dir),
            OperationHistory(self.data_dir),
            SecretScrubber(),
            cancel_grace=4.0,
        )
        self.service = SecretService(
            client=client,
            engine=self.engine,
            environ=environ if environ is not None else {"OPENAI_API_KEY": MARKER},
            provider_envs=provider_env_index(self.library),
        )
        app = FastAPI()
        install_error_handlers(app)
        key_check = KeyCheckService(client=client, engine=self.engine, library=self.library)
        app.include_router(
            build_secrets_router(client, self.service, key_check=key_check), prefix=PREFIX
        )
        self.client = TestClient(app)

    def __enter__(self) -> Harness:
        # Один цикл событий на все запросы: задача операции живёт между запросами.
        self.client.__enter__()
        return self

    def __exit__(self, *exc: object) -> None:
        self.client.__exit__(*exc)

    def wait_op(self, op_id: str, timeout: float = 5.0) -> Any:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            op = self.engine.get(op_id)
            if op is not None and op.status not in (
                OperationStatus.QUEUED,
                OperationStatus.RUNNING,
                OperationStatus.CANCELLING,
            ):
                return op
            time.sleep(0.02)
        return self.engine.get(op_id)


def _assert_marker_absent(harness: Harness, op_id: str, marker: str, response_text: str) -> None:
    op = harness.engine.get(op_id)
    assert op is not None
    assert marker not in op.model_dump_json()
    for line in harness.engine.logs.read(op_id).lines:
        assert marker not in line.text
    for path in harness.data_dir.rglob("*"):
        if path.is_file():
            assert marker not in path.read_bytes().decode("utf-8", errors="replace"), path
    assert marker not in response_text


def test_set_secret_env_source_and_validation_errors(tmp_path: Path) -> None:
    stub = StubClient()
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        response = h.client.post(
            f"{PREFIX}/secrets",
            json={
                "hosts": ["api.example.com"],
                "env": "API_KEY",
                "source": "env",
                "sourceName": "OPENAI_API_KEY",
            },
        )
        assert response.status_code == 202
        op = response.json()
        assert op["type"] == "secret.set"
        assert op["title"] == {"code": "op.secret.set", "params": {"env": "API_KEY"}}
        done = h.wait_op(op["id"])
        assert done.status is OperationStatus.SUCCEEDED
        assert stub.custom_calls[0][1] == MARKER
        _assert_marker_absent(h, op["id"], MARKER, response.text)

        missing_value = h.client.post(
            f"{PREFIX}/secrets",
            json={"hosts": ["api.example.com"], "env": "API_KEY", "source": "value"},
        )
        assert missing_value.status_code == 400
        assert missing_value.json()["error"]["code"] == "secret.source_invalid"
        assert missing_value.json()["error"]["params"] == {
            "source": "value",
            "field": "value",
        }

        missing_name = h.client.post(
            f"{PREFIX}/secrets",
            json={"hosts": ["api.example.com"], "env": "API_KEY", "source": "env"},
        )
        assert missing_name.status_code == 400
        assert missing_name.json()["error"]["params"]["field"] == "sourceName"

        unavailable = h.client.post(
            f"{PREFIX}/secrets",
            json={
                "hosts": ["api.example.com"],
                "env": "API_KEY",
                "source": "env",
                "sourceName": "ABSENT_VARIABLE",
            },
        )
        assert unavailable.status_code == 400
        assert unavailable.json()["error"]["code"] == "secret.source_unavailable"
        assert unavailable.json()["error"]["params"] == {"name": "ABSENT_VARIABLE"}


def test_set_secret_command_and_ref_sources_reach_cli_arguments(tmp_path: Path) -> None:
    stub = StubClient()
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        command = h.client.post(
            f"{PREFIX}/secrets",
            json={
                "hosts": ["api.example.com"],
                "env": "API_KEY",
                "source": "command",
                "sourceCommand": "gh auth token",
            },
        )
        assert command.status_code == 202
        done = h.wait_op(command.json()["id"])
        assert done.status is OperationStatus.SUCCEEDED
        spec, value = stub.custom_calls[0]
        assert spec.command == "gh auth token"
        assert value is None

        ref = h.client.post(
            f"{PREFIX}/secrets",
            json={
                "hosts": ["api.example.com"],
                "env": "API_KEY",
                "source": "ref",
                "sourceRef": "op://Private/Key/api",
                "sourceRefresh": "55m",
            },
        )
        assert ref.status_code == 202
        done = h.wait_op(ref.json()["id"])
        assert done.status is OperationStatus.SUCCEEDED
        spec, value = stub.custom_calls[1]
        assert spec.ref == "op://Private/Key/api"
        assert spec.refresh == "55m"
        assert value is None


def test_service_secret_route_statuses(tmp_path: Path) -> None:
    stub = StubClient()
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        response = h.client.post(
            f"{PREFIX}/secrets/service",
            json={"service": "anthropic", "value": MARKER},
        )
        assert response.status_code == 202
        op = response.json()
        assert op["type"] == "secret.set"
        assert op["title"] == {"code": "op.secret.set_service", "params": {"service": "anthropic"}}
        done = h.wait_op(op["id"])
        assert done.status is OperationStatus.SUCCEEDED
        assert done.steps[0].detail == {"stored": False}
        _assert_marker_absent(h, op["id"], MARKER, response.text)

        unknown = h.client.post(
            f"{PREFIX}/secrets/service", json={"service": "not-a-service", "value": "x"}
        )
        assert unknown.status_code == 400
        assert unknown.json()["error"]["code"] == "secret.service_unknown"

        exists = h.client.post(
            f"{PREFIX}/secrets/service", json={"service": "anthropic", "value": MARKER}
        )
        assert exists.status_code == 409
        assert exists.json()["error"]["code"] == "secret.service_exists"
        assert exists.json()["error"]["params"] == {"service": "anthropic"}

        forced = h.client.post(
            f"{PREFIX}/secrets/service",
            json={"service": "anthropic", "value": MARKER, "force": True},
        )
        assert forced.status_code == 202
        done = h.wait_op(forced.json()["id"])
        assert done.status is OperationStatus.SUCCEEDED


def test_service_oauth_route_statuses(tmp_path: Path) -> None:
    with Harness(tmp_path, client=cast(SbxApi, StubClient())) as h:
        response = h.client.post(f"{PREFIX}/secrets/service/oauth", json={"service": "openai"})
        assert response.status_code == 202
        op = response.json()
        assert op["type"] == "secret.oauth"
        assert op["title"] == {"code": "op.secret.oauth", "params": {"service": "openai"}}
        # Источника псевдотерминала в стенде нет: операция честно падает.
        done = h.wait_op(op["id"])
        assert done.status is OperationStatus.FAILED
        assert done.error is not None and done.error.code == "secret.oauth_failed"

        unsupported = h.client.post(f"{PREFIX}/secrets/service/oauth", json={"service": "github"})
        assert unsupported.status_code == 400
        assert unsupported.json()["error"]["code"] == "secret.oauth_unsupported"

        unknown = h.client.post(
            f"{PREFIX}/secrets/service/oauth", json={"service": "not-a-service"}
        )
        assert unknown.status_code == 400
        assert unknown.json()["error"]["code"] == "secret.service_unknown"


def test_oauth_operation_puts_url_into_start_step_and_hides_terminal(tmp_path: Path) -> None:
    stub = StubClient()
    source = _ContractOauthSource(
        store=lambda: stub.set_service_secret(ServiceSecretSpec(service="openai"), None)
    )
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        h.service.set_oauth_source(source)
        response = h.client.post(f"{PREFIX}/secrets/service/oauth", json={"service": "openai"})
        assert response.status_code == 202
        op = response.json()
        done = h.wait_op(op["id"], timeout=10.0)
        assert done.status is OperationStatus.SUCCEEDED
        steps = done.model_dump(mode="json", by_alias=True)["steps"]
        assert [step["id"] for step in steps] == ["start", "wait", "verify"]
        assert steps[0]["detail"] == {"url": OAUTH_URL}
        log_text = "\n".join(line.text for line in h.engine.logs.read(op["id"]).lines)
        assert OAUTH_URL not in log_text
        assert "Sign in" not in log_text


class _ContractOauthSession:
    def __init__(self, source: _ContractOauthSource, on_exit: Any) -> None:
        self.source = source
        self.on_exit = on_exit
        self.ctrl_c_calls = 0
        self.close_calls = 0

    def start(self) -> None:
        self.source.on_output(f"Sign in: {OAUTH_URL}\r\n")
        if self.source.store is not None:
            self.source.store()
        self.on_exit(0)

    def write(self, text: str) -> None:
        del text

    def ctrl_c(self) -> None:
        self.ctrl_c_calls += 1

    def close(self) -> None:
        self.close_calls += 1

    def is_alive(self) -> bool:
        return False

    def exit_code(self) -> int | None:
        return 0


class _ContractOauthSource(OauthSource):
    """Источник сеанса OAuth для стенда: строка со ссылкой и сразу код выхода."""

    def __init__(self, *, store: Any = None) -> None:
        self.store = store
        self.on_output: Any = None

    def open(
        self,
        *,
        service: str,
        on_output: Any,
        on_exit: Any,
    ) -> OauthPty:
        del service
        self.on_output = on_output
        session = _ContractOauthSession(self, on_exit)
        session.start()
        return cast(OauthPty, session)


def test_services_and_env_candidates_views(tmp_path: Path) -> None:
    stub = StubClient()
    stub.services.append(SecretInfo(scope="global", type="service", name="openai"))
    with Harness(
        tmp_path,
        client=cast(SbxApi, stub),
        environ={"OPENAI_API_KEY": MARKER, "GH_TOKEN": "ghp-x"},
        with_provider=True,
    ) as h:
        services = h.client.get(f"{PREFIX}/secrets/services")
        assert services.status_code == 200
        items = services.json()["services"]
        assert [item["name"] for item in items] == [
            "anthropic",
            "copilot",
            "cursor",
            "devin",
            "droid",
            "github",
            "google",
            "groq",
            "mistral",
            "nebius",
            "openai",
            "openrouter",
            "xai",
        ]
        by_name = {item["name"]: item for item in items}
        assert by_name["openai"]["oauth"] is True
        assert by_name["devin"]["oauth"] is False
        assert by_name["devin"]["checkable"] is False
        assert by_name["openai"]["checkable"] is True
        assert by_name["openai"]["stored"] is True
        assert by_name["anthropic"]["stored"] is False

        candidates = h.client.get(f"{PREFIX}/secrets/env-candidates")
        assert candidates.status_code == 200
        entries = candidates.json()["entries"]
        by_env = {item["env"]: item for item in entries}
        assert by_env["OPENAI_API_KEY"]["service"] == "openai"
        assert by_env["OPENAI_API_KEY"]["providers"] == ["contract-cloud"]
        assert by_env["OPENAI_API_KEY"]["stored"] is True
        assert by_env["GH_TOKEN"]["service"] == "github"
        assert by_env["GH_TOKEN"]["providers"] == []
        assert by_env["GH_TOKEN"]["stored"] is False
        # Значений переменных в ответе нет.
        assert MARKER not in candidates.text


def test_reads_without_client_keep_stored_null(tmp_path: Path) -> None:
    with Harness(tmp_path / "a", client=None) as h:
        services = h.client.get(f"{PREFIX}/secrets/services")
        assert services.status_code == 200
        assert all(item["stored"] is None for item in services.json()["services"])

        candidates = h.client.get(f"{PREFIX}/secrets/env-candidates")
        assert candidates.status_code == 200
        assert all(item["stored"] is None for item in candidates.json()["entries"])

        for method, url, body in (
            ("POST", f"{PREFIX}/secrets", {"hosts": ["a.example.com"], "env": "A"}),
            ("POST", f"{PREFIX}/secrets/service", {"service": "openai"}),
            ("POST", f"{PREFIX}/secrets/service/oauth", {"service": "openai"}),
            ("POST", f"{PREFIX}/secrets/import", {"content": "a.example.com A=1", "entries": [0]}),
            (
                "POST",
                f"{PREFIX}/secrets/import/env",
                {"items": [{"service": "openai", "env": "A"}]},
            ),
        ):
            response = h.client.request(method, url, json=body)
            assert response.status_code == 503, (method, url, response.text)
            assert response.json()["error"]["code"] == "system.no_sbx"


def test_import_preview_route_statuses(tmp_path: Path) -> None:
    with Harness(tmp_path, client=cast(SbxApi, StubClient())) as h:
        content = (
            "# комментарий\n"
            "api.example.com,other.io API_KEY=secret-one-value\n"
            "\n"
            "broken line without pair\n"
        )
        response = h.client.post(f"{PREFIX}/secrets/import/preview", json={"content": content})
        assert response.status_code == 200
        body = response.json()
        assert body["total"] == 2
        assert body["accepted"] == 1
        assert body["entries"][0] == {
            "index": 0,
            "line": 2,
            "hosts": ["api.example.com", "other.io"],
            "env": "API_KEY",
            "status": "new",
            "problem": None,
        }
        assert body["entries"][1]["status"] == "invalid"
        assert body["entries"][1]["problem"] == "secret.import_invalid"
        assert "secret-one-value" not in response.text

        too_large = h.client.post(
            f"{PREFIX}/secrets/import/preview", json={"content": "x" * (64 * 1024 + 1)}
        )
        assert too_large.status_code == 400
        assert too_large.json()["error"]["code"] == "secret.import_too_large"

        empty = h.client.post(
            f"{PREFIX}/secrets/import/preview", json={"content": "# только комментарий\n"}
        )
        assert empty.status_code == 400
        assert empty.json()["error"]["code"] == "secret.import_invalid"


def test_import_route_hides_file_values(tmp_path: Path) -> None:
    stub = StubClient()
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        content = "api.example.com API_KEY=contract-file-secret\nother.io B_KEY=another-secret\n"
        response = h.client.post(
            f"{PREFIX}/secrets/import", json={"content": content, "entries": [0]}
        )
        assert response.status_code == 202
        op = response.json()
        assert op["type"] == "secret.import"
        assert op["title"] == {"code": "op.secret.import", "params": {"count": 1}}
        done = h.wait_op(op["id"])
        assert done.status is OperationStatus.SUCCEEDED
        verify = next(step for step in done.steps if step.id == "verify")
        assert verify.detail == {"written": 1, "failed": 0, "skipped": 0}
        assert stub.custom_calls[0][1] == "contract-file-secret"
        _assert_marker_absent(h, op["id"], "contract-file-secret", response.text)

        nothing = h.client.post(
            f"{PREFIX}/secrets/import", json={"content": content, "entries": [99]}
        )
        assert nothing.status_code == 400
        assert nothing.json()["error"]["code"] == "secret.import_nothing"


def test_import_env_route_statuses(tmp_path: Path) -> None:
    stub = StubClient()
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        response = h.client.post(
            f"{PREFIX}/secrets/import/env",
            json={"items": [{"service": "openai", "env": "OPENAI_API_KEY"}]},
        )
        assert response.status_code == 202
        op = response.json()
        assert op["type"] == "secret.import"
        assert op["title"] == {"code": "op.secret.import_env", "params": {"count": 1}}
        done = h.wait_op(op["id"])
        assert done.status is OperationStatus.SUCCEEDED
        verify = next(step for step in done.steps if step.id == "verify")
        assert verify.detail == {"written": 1, "failed": 0, "skipped": 0}
        _assert_marker_absent(h, op["id"], MARKER, response.text)

        missing = h.client.post(
            f"{PREFIX}/secrets/import/env",
            json={"items": [{"service": "openai", "env": "ABSENT_VARIABLE"}]},
        )
        assert missing.status_code == 400
        assert missing.json()["error"]["code"] == "secret.source_unavailable"

        unknown = h.client.post(
            f"{PREFIX}/secrets/import/env",
            json={"items": [{"service": "not-a-service", "env": "OPENAI_API_KEY"}]},
        )
        assert unknown.status_code == 400
        assert unknown.json()["error"]["code"] == "secret.service_unknown"

        # Ключ уже записан: конфликт, замена — только с force.
        conflict = h.client.post(
            f"{PREFIX}/secrets/import/env",
            json={"items": [{"service": "openai", "env": "OPENAI_API_KEY"}]},
        )
        assert conflict.status_code == 409
        assert conflict.json()["error"]["code"] == "secret.service_exists"

        forced = h.client.post(
            f"{PREFIX}/secrets/import/env",
            json={"items": [{"service": "openai", "env": "OPENAI_API_KEY"}], "force": True},
        )
        assert forced.status_code == 202
        done = h.wait_op(forced.json()["id"])
        assert done.status is OperationStatus.SUCCEEDED


def test_service_set_failure_hidden_from_operation_body(tmp_path: Path) -> None:
    stub = StubClient()
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        # Неизвестный источник — 400 до операции.
        bad_source = h.client.post(
            f"{PREFIX}/secrets/service",
            json={"service": "openai", "source": "ref", "value": MARKER},
        )
        assert bad_source.status_code == 400
        assert bad_source.json()["error"]["params"]["field"] == "sourceRef"
        assert json.loads(json.dumps(stub.service_calls)) == []
