"""Контракт маршрутов ключей и переменных окружения: статусы, тело без значения, 404/409/503."""

from __future__ import annotations

import json
import logging
import time
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.environment import build_environment_router
from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.images import build_images_router
from sbx_studio.api.library import build_library_router
from sbx_studio.api.secrets import build_secrets_router
from sbx_studio.environment.key_check import KeyCheckService
from sbx_studio.environment.operations import SecretService
from sbx_studio.environment.service import EnvironmentService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.secrets import CustomSecretSpec
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import (
    CustomSecretInfo,
    SandboxInfo,
    SandboxSummary,
    SecretInfo,
    SecretsList,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

PREFIX = "/api/v1"
MARKER = "sk-secret-MARKER-contract-1234567890"
MARKER_ENV = "sk-env-MARKER-contract-0987654321"
FIXTURES = Path(__file__).resolve().parents[3] / "fixtures" / "sbx"


class StubClient:
    """Клиент-заглушка для маршрутов ключей и переменных песочницы."""

    def __init__(self) -> None:
        self.custom: list[CustomSecretInfo] = []
        self.set_calls: list[tuple[CustomSecretSpec, str]] = []
        self.sandboxes = [
            SandboxSummary(name="running", status="running"),
            SandboxSummary(name="stopped", status="stopped"),
        ]
        self.pairs = [
            ("HTTP_PROXY", "http://proxy:3128"),
            ("CUSTOM_TOKEN", MARKER_ENV),
            ("PLAIN", "value"),
        ]

    def list_secrets(self, sandbox: str | None = None, *, on_output: Any = None) -> SecretsList:
        del on_output
        items = [item.model_copy(deep=True) for item in self.custom]
        if sandbox is not None:
            items = [item for item in items if item.scope == sandbox]
        return SecretsList(
            secrets=[SecretInfo(scope="global", type="service", name="demo", secret="(stored)")],
            custom_secrets=items,
        )

    def set_custom_secret(
        self,
        spec: CustomSecretSpec,
        value: str,
        *,
        on_output: Any = None,
    ) -> list[CustomSecretInfo]:
        self.set_calls.append((spec, value))
        if on_output is not None:
            on_output("stdout", f"stored secret {value}")
        scope = spec.sandbox or "global"
        item = CustomSecretInfo(
            scope=scope,
            targets=list(spec.hosts),
            env=spec.env,
            placeholder=spec.placeholder or "generated-placeholder",
            value="(stored)",
        )
        self.custom.append(item)
        return [item.model_copy(deep=True)]

    def list_sandboxes(self, *, on_output: Any = None) -> list[SandboxSummary]:
        del on_output
        return [item.model_copy(deep=True) for item in self.sandboxes]

    def inspect(self, name: str, *, on_output: Any = None) -> SandboxInfo:
        del on_output
        summary = next((item for item in self.sandboxes if item.name == name), None)
        if summary is None:
            raise SbxError(
                "sbx.command_failed",
                {"args": ["inspect", name, "--format", "json"], "exitCode": 1},
                f"inspect {name} failed",
                raw=f"error: sandbox '{name}' not found\n",
                exit_code=1,
            )
        return SandboxInfo(id=f"id-{name}", name=name, state=summary.status)

    def sandbox_env(self, sandbox: str, *, on_output: Any = None) -> list[tuple[str, str]]:
        del sandbox, on_output
        return list(self.pairs)

    def sandbox_env_value(self, sandbox: str, env: str, *, on_output: Any = None) -> str | None:
        del sandbox, on_output
        return dict(self.pairs).get(env)

    def cancel_active(self) -> int:
        return 0


class Harness:
    """Приложение с новыми роутерами и службами на временном каталоге."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        client: SbxApi | None,
        with_library: bool = True,
    ) -> None:
        self.data_dir = tmp_path / "data"
        self.data_dir.mkdir(parents=True)
        self.settings = SettingsStore(self.data_dir / "settings.json")
        self.library = LibraryService(self.settings)
        if with_library:
            self.library.create_library(tmp_path / "lib")
        self.engine = OperationEngine(
            EventBus(),
            OperationLogs(self.data_dir),
            OperationHistory(self.data_dir),
            SecretScrubber(),
            cancel_grace=1.0,
        )
        self.secrets = SecretService(client=client, engine=self.engine)
        self.key_check = KeyCheckService(client=client, engine=self.engine, library=self.library)
        self.environment = EnvironmentService(client)
        app = FastAPI()
        install_error_handlers(app)
        app.include_router(build_library_router(self.library), prefix=PREFIX)
        app.include_router(build_images_router(self.library), prefix=PREFIX)
        app.include_router(
            build_secrets_router(client, self.secrets, key_check=self.key_check), prefix=PREFIX
        )
        app.include_router(build_environment_router(self.environment, self.library), prefix=PREFIX)
        self.client = TestClient(app)

    def __enter__(self) -> Harness:
        # Один цикл событий на все запросы: задача операции живёт между запросами.
        # Без этого каждый запрос получает свой цикл, и операция, не успевшая
        # завершиться внутри запроса, снимается вместе с ним - «прервано».
        self.client.__enter__()
        return self

    def __exit__(self, *exc: object) -> None:
        self.client.__exit__(*exc)


def _record(directory: Path, name: str, args: list[str], stdout: str) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    (directory / name).write_text(
        json.dumps(
            {
                "tool": "sbx",
                "version": "v0.56.0",
                "args": args,
                "exitCode": 0,
                "durationMs": 10,
                "stdout": stdout,
                "stderr": "",
                "recordedAt": "2026-12-14T16:00:00Z",
                "redactions": [],
            }
        ),
        encoding="utf-8",
    )


def _wait_op(engine: OperationEngine, op_id: str, timeout: float = 5.0) -> Any:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        op = engine.get(op_id)
        if op is not None and op.status not in (
            OperationStatus.QUEUED,
            OperationStatus.RUNNING,
            OperationStatus.CANCELLING,
        ):
            return op
        time.sleep(0.02)
    return engine.get(op_id)


def test_secrets_list_from_record_with_sandbox_filter(tmp_path: Path) -> None:
    records = tmp_path / "records"
    payload = {
        "secrets": [
            {"scope": "global", "type": "service", "name": "github", "secret": "(stored)"},
            {"scope": "demo", "type": "service", "name": "s-reg", "secret": "(stored)"},
        ],
        "custom_secrets": [
            {
                "scope": "global",
                "targets": ["api.example.com"],
                "env": "API_KEY",
                "placeholder": "ph-global",
                "value": "(stored)",
                "header_binding": "Authorization",
            },
            {
                "scope": "demo",
                "targets": ["*.example.com"],
                "env": "DEMO_KEY",
                "placeholder": "ph-demo",
                "value": "(stored)",
                "header_binding": None,
            },
        ],
        "shadowed_services": ["github"],
        "env_only_count": 2,
    }
    _record(
        records,
        "secret-ls.json",
        ["secret", "ls", "--json"],
        json.dumps(payload),
    )
    h = Harness(tmp_path, client=FakeSbx(RecordStore(records)))

    view = h.client.get(f"{PREFIX}/secrets")
    assert view.status_code == 200
    body = view.json()
    assert body["envOnlyCount"] == 2
    assert body["shadowedServices"] == ["github"]
    assert [item["name"] for item in body["service"]] == ["github", "s-reg"]
    assert body["service"][0]["maskedValue"] == "(stored)"
    assert [item["env"] for item in body["custom"]] == ["API_KEY", "DEMO_KEY"]
    assert body["custom"][0]["maskedValue"] == "(stored)"
    assert body["custom"][0]["headerBinding"] == "Authorization"

    filtered = h.client.get(f"{PREFIX}/secrets", params={"sandbox": "demo"})
    assert filtered.status_code == 200
    data = filtered.json()
    assert [item["name"] for item in data["service"]] == ["s-reg"]
    assert [item["env"] for item in data["custom"]] == ["DEMO_KEY"]


def test_image_env_route_and_save_warnings(tmp_path: Path) -> None:
    h = Harness(tmp_path, client=None)
    doc = h.client.get(f"{PREFIX}/images/opencode").json()
    document = doc["document"]
    document["tools"] = ["dotnet"]
    document["env"] = {"NOTE": "hello", "PATH": "/opt/bin"}
    saved = h.client.put(
        f"{PREFIX}/images/opencode",
        json={"document": document, "baseHash": doc["hash"]},
    )
    assert saved.status_code == 200
    saved_body = saved.json()
    assert [issue["code"] for issue in saved_body["warnings"]] == ["env.warning.path"]

    report = h.client.post(f"{PREFIX}/library/validate")
    assert report.status_code == 200
    report_body = report.json()
    assert report_body["ok"] is True
    assert [issue["code"] for issue in report_body["warnings"]] == ["env.warning.path"]

    env = h.client.get(f"{PREFIX}/images/opencode/env")
    assert env.status_code == 200
    entries = env.json()
    by_name = {item["name"]: item for item in entries}
    assert by_name["NOTE"] == {"name": "NOTE", "value": "hello", "source": "image"}
    assert by_name["PATH"]["source"] == "image"
    assert by_name["DOTNET_NOLOGO"]["source"] == "tool:dotnet"

    missing = h.client.get(f"{PREFIX}/images/ghost/env")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "render.image_not_found"


def test_sandbox_env_200_404_409_503(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    with Harness(tmp_path, client=cast(SbxApi, StubClient())) as h:
        with caplog.at_level(logging.DEBUG):
            running = h.client.get(f"{PREFIX}/sandboxes/running/env")
        assert running.status_code == 200
        body = running.json()
        assert body["name"] == "running"
        assert [(e["name"], e["source"], e["secretLike"]) for e in body["entries"]] == [
            ("HTTP_PROXY", "sbx", False),
            ("CUSTOM_TOKEN", "sandbox", True),
            ("PLAIN", "sandbox", False),
        ]
        assert [e["value"] for e in body["entries"]] == [
            "http://proxy:3128",
            "••••••••",
            "value",
        ]
        # Настоящее значение секрета не уходит в список и в журнал.
        assert MARKER_ENV not in running.text
        assert MARKER_ENV not in caplog.text

        missing = h.client.get(f"{PREFIX}/sandboxes/ghost/env")
        assert missing.status_code == 404
        assert missing.json()["error"]["code"] == "sandbox.not_found"

        stopped = h.client.get(f"{PREFIX}/sandboxes/stopped/env")
        assert stopped.status_code == 409
        assert stopped.json()["error"]["code"] == "env.sandbox_stopped"
        assert stopped.json()["error"]["params"] == {"name": "stopped"}

        with caplog.at_level(logging.DEBUG):
            revealed = h.client.post(
                f"{PREFIX}/sandboxes/running/env/reveal",
                json={"name": "CUSTOM_TOKEN"},
            )
        assert revealed.status_code == 200
        assert revealed.json() == {"name": "CUSTOM_TOKEN", "value": MARKER_ENV}
        assert MARKER_ENV not in caplog.text
        assert MARKER_ENV not in h.client.get(f"{PREFIX}/sandboxes/running/env").text

        plain = h.client.post(f"{PREFIX}/sandboxes/running/env/reveal", json={"name": "PLAIN"})
        assert plain.status_code == 200
        assert plain.json() == {"name": "PLAIN", "value": "value"}

        absent = h.client.post(f"{PREFIX}/sandboxes/running/env/reveal", json={"name": "ABSENT"})
        assert absent.status_code == 404
        assert absent.json()["error"]["code"] == "env.var_not_found"
        assert absent.json()["error"]["params"] == {"name": "ABSENT"}

        ghost = h.client.post(f"{PREFIX}/sandboxes/ghost/env/reveal", json={"name": "CUSTOM_TOKEN"})
        assert ghost.status_code == 404
        assert ghost.json()["error"]["code"] == "sandbox.not_found"

        stopped_reveal = h.client.post(
            f"{PREFIX}/sandboxes/stopped/env/reveal", json={"name": "CUSTOM_TOKEN"}
        )
        assert stopped_reveal.status_code == 409
        assert stopped_reveal.json()["error"]["code"] == "env.sandbox_stopped"
        assert MARKER_ENV not in stopped_reveal.text

        # Имя переменной — не ключ команды и не произвольный текст.
        for bad in ("-0", "A B", "X;id", ""):
            invalid_name = h.client.post(
                f"{PREFIX}/sandboxes/running/env/reveal", json={"name": bad}
            )
            assert invalid_name.status_code == 400, bad
            assert invalid_name.json()["error"]["code"] == "request.invalid", bad

        offline = Harness(tmp_path / "offline", client=None, with_library=False)
        set_body = {"hosts": ["a.example.com"], "env": "A", "value": "x"}
        for method, url, body in (
            ("GET", f"{PREFIX}/secrets", None),
            ("GET", f"{PREFIX}/sandboxes/running/env", None),
            ("POST", f"{PREFIX}/sandboxes/running/env/reveal", {"name": "CUSTOM_TOKEN"}),
            ("POST", f"{PREFIX}/secrets", set_body),
            ("POST", f"{PREFIX}/secrets/remove", {"env": "A"}),
        ):
            response = offline.client.request(method, url, json=body)
            assert response.status_code == 503, (method, url, response.text)
            assert response.json()["error"]["code"] == "system.no_sbx"

    files = [path for path in h.data_dir.rglob("*") if path.is_file()]
    for path in files:
        assert MARKER_ENV not in path.read_bytes().decode("utf-8", errors="replace"), path


def test_secret_set_202_body_without_value(tmp_path: Path) -> None:
    stub = StubClient()
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        response = h.client.post(
            f"{PREFIX}/secrets",
            json={
                "hosts": ["api.example.com", "*.example.org"],
                "env": "API_KEY",
                "headers": ["X-Api-Key"],
                "placeholder": "ph-1",
                "value": MARKER,
            },
        )
        assert response.status_code == 202
        assert MARKER not in response.text
        op = response.json()
        assert op["type"] == "secret.set"
        assert op["title"]["code"] == "op.secret.set"
        assert op["title"]["params"] == {"env": "API_KEY"}

        done = _wait_op(h.engine, op["id"])
        assert done.status is OperationStatus.SUCCEEDED
        assert len(stub.set_calls) == 1
        spec, value = stub.set_calls[0]
        assert spec.hosts == ("api.example.com", "*.example.org")
        assert value == MARKER
        assert MARKER not in done.model_dump_json()
        for line in h.engine.logs.read(op["id"]).lines:
            assert MARKER not in line.text

        files = [path for path in h.data_dir.rglob("*") if path.is_file()]
        for path in files:
            assert MARKER not in path.read_bytes().decode("utf-8", errors="replace"), path


def test_secret_remove_202(tmp_path: Path) -> None:
    stub = StubClient()
    stub.custom.append(
        CustomSecretInfo(
            scope="global",
            targets=["api.example.com"],
            env="API_KEY",
            placeholder="ph-1",
            value="(stored)",
        )
    )
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        response = h.client.post(
            f"{PREFIX}/secrets/remove", json={"env": "API_KEY", "placeholder": "ph-1"}
        )
        assert response.status_code == 202
        op = response.json()
        assert op["type"] == "secret.remove"
        assert op["title"]["code"] == "op.secret.remove"
        done = _wait_op(h.engine, op["id"])
        assert done.status is OperationStatus.FAILED
        assert done.error is not None and done.error.code == "secret.remove_unsupported"
