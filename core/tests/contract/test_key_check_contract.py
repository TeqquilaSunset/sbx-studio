"""Контракт проверки ключа: 202 с операцией secret.check, 400/404/409/503 с кодами (FR-SEC-05)."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, cast

from fastapi import FastAPI
from fastapi.testclient import TestClient

from sbx_studio.api.errors import install_error_handlers
from sbx_studio.api.secrets import build_secrets_router
from sbx_studio.environment.key_check import KeyCheckService
from sbx_studio.environment.operations import SecretService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import SandboxProbeResult
from sbx_studio.sbx.models import CustomSecretInfo, SandboxInfo, SecretsList
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

PREFIX = "/api/v1"


class StubClient:
    """Клиент-заглушка: песочницы, список ключей и готовый исход запроса."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.custom: list[CustomSecretInfo] = []
        self.probe_calls: list[dict[str, Any]] = []
        self.probe_result: SandboxProbeResult = SandboxProbeResult(
            exit_code=0, http_code=200, body=None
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

    def list_secrets(self, sandbox: str | None = None, *, on_output: Any = None) -> SecretsList:
        del sandbox, on_output
        return SecretsList(custom_secrets=[item.model_copy(deep=True) for item in self.custom])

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
        del on_output
        self.probe_calls.append(
            {"sandbox": sandbox, "url": url, "header": header, "env": env, "with_body": with_body}
        )
        return self.probe_result

    def cancel_active(self) -> int:
        return 0


class Harness:
    """Приложение с роутером ключей на временном каталоге."""

    def __init__(self, tmp_path: Path, *, client: SbxApi | None) -> None:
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
        secrets = SecretService(client=client, engine=self.engine)
        key_check = KeyCheckService(client=client, engine=self.engine, library=self.library)
        app = FastAPI()
        install_error_handlers(app)
        app.include_router(
            build_secrets_router(client, secrets, key_check=key_check), prefix=PREFIX
        )
        self.client = TestClient(app)

    def __enter__(self) -> Harness:
        # Один цикл событий на все запросы: задача операции живёт между запросами.
        self.client.__enter__()
        return self

    def __exit__(self, *exc: object) -> None:
        self.client.__exit__(*exc)

    def write_provider(self, name: str, *, env: str = "CORP_API_KEY") -> None:
        path = self.library.current().root / "providers" / f"{name}.yaml"
        path.parent.mkdir(parents=True, exist_ok=True)
        lines = ["schema: 1", "title: Corp", "endpoint: https://corp.example.test/v1"]
        if env:
            lines += ["auth:", "  secret:", f"    env: {env}"]
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")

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


def test_key_check_202_operation_with_steps(tmp_path: Path) -> None:
    stub = StubClient()
    stub.add_sandbox("demo")
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        h.write_provider("corp")

        response = h.client.post(f"{PREFIX}/sandboxes/demo/key-check", json={"provider": "corp"})
        assert response.status_code == 202
        op = response.json()
        assert op["type"] == "secret.check"
        assert op["title"]["code"] == "op.secret.check"
        assert op["title"]["params"] == {"target": "corp"}
        assert op["object"] == "demo"

        done = h.wait_op(op["id"])
        assert done is not None and done.status is OperationStatus.SUCCEEDED
        assert [step.id for step in done.steps] == ["check", "request", "verdict"]
        check, request, verdict = done.steps
        assert check.status is StepStatus.SUCCEEDED
        assert check.detail == {
            "target": {
                "kind": "provider",
                "name": "corp",
                "url": "https://corp.example.test/v1/models",
                "env": "CORP_API_KEY",
                "header": "Authorization: Bearer",
            }
        }
        assert request.status is StepStatus.SUCCEEDED
        assert request.detail == {"httpCode": 200}
        assert verdict.status is StepStatus.SUCCEEDED
        assert verdict.detail == {"verdict": "ok", "httpCode": 200}

        # В вызове адаптера нет значения ключа — только адрес, схема и имя переменной.
        assert stub.probe_calls == [
            {
                "sandbox": "demo",
                "url": "https://corp.example.test/v1/models",
                "header": "Authorization: Bearer",
                "env": "CORP_API_KEY",
                "with_body": False,
            }
        ]


def test_key_check_verdict_invalid_is_data(tmp_path: Path) -> None:
    """401 от сервера — вердикт «ключ неверен» в данных шага, операция успешна."""
    stub = StubClient()
    stub.add_sandbox("demo")
    stub.probe_result = SandboxProbeResult(exit_code=0, http_code=401, body=None)
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        h.write_provider("corp")
        response = h.client.post(f"{PREFIX}/sandboxes/demo/key-check", json={"provider": "corp"})
        assert response.status_code == 202
        done = h.wait_op(response.json()["id"])
        assert done is not None and done.status is OperationStatus.SUCCEEDED
        assert done.steps[2].status is StepStatus.FAILED
        assert done.steps[2].detail == {"verdict": "invalid", "httpCode": 401}


def test_key_check_request_validation_400(tmp_path: Path) -> None:
    stub = StubClient()
    stub.add_sandbox("demo")
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        for body, expected in (
            ({}, "secret.target_required"),
            ({"provider": "corp", "service": "openai"}, "secret.target_ambiguous"),
            ({"service": "ghost"}, "secret.service_unknown"),
        ):
            response = h.client.post(f"{PREFIX}/sandboxes/demo/key-check", json=body)
            assert response.status_code == 400, body
            assert response.json()["error"]["code"] == expected, body


def test_key_check_not_found_404(tmp_path: Path) -> None:
    stub = StubClient()
    stub.add_sandbox("demo")
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        h.write_provider("corp")

        missing_sandbox = h.client.post(
            f"{PREFIX}/sandboxes/ghost/key-check", json={"provider": "corp"}
        )
        assert missing_sandbox.status_code == 404
        assert missing_sandbox.json()["error"]["code"] == "sandbox.not_found"

        missing_provider = h.client.post(
            f"{PREFIX}/sandboxes/demo/key-check", json={"provider": "ghost"}
        )
        assert missing_provider.status_code == 404
        assert missing_provider.json()["error"]["code"] == "provider.not_found"

        missing_secret = h.client.post(f"{PREFIX}/sandboxes/demo/key-check", json={"env": "GONE"})
        assert missing_secret.status_code == 404
        assert missing_secret.json()["error"]["code"] == "secret.not_found"

        stub.custom.append(
            CustomSecretInfo(
                scope="other",
                targets=["api.example.com"],
                env="OTHER_KEY",
                placeholder="ph",
                value="(stored)",
            )
        )
        other_scope = h.client.post(f"{PREFIX}/sandboxes/demo/key-check", json={"env": "OTHER_KEY"})
        assert other_scope.status_code == 404
        assert other_scope.json()["error"]["code"] == "secret.not_found_in_scope"
        assert other_scope.json()["error"]["params"] == {
            "env": "OTHER_KEY",
            "sandbox": "demo",
        }
        assert stub.probe_calls == []


def test_key_check_conflict_409(tmp_path: Path) -> None:
    stub = StubClient()
    stub.add_sandbox("demo", state="stopped")
    stub.add_sandbox("live")
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        stopped = h.client.post(f"{PREFIX}/sandboxes/demo/key-check", json={"service": "openai"})
        assert stopped.status_code == 409
        body = stopped.json()["error"]
        assert body["code"] == "secret.sandbox_not_running"
        assert body["params"] == {"name": "demo", "state": "stopped"}
        assert body["hints"] == ["sandbox.hint.start_first"]

        # Сервис без адреса проверки — конфликт и на работающей песочнице.
        uncheckable = h.client.post(f"{PREFIX}/sandboxes/live/key-check", json={"service": "devin"})
        assert uncheckable.status_code == 409
        assert uncheckable.json()["error"]["code"] == "secret.service_uncheckable"


def test_key_check_without_client_503(tmp_path: Path) -> None:
    with Harness(tmp_path, client=None) as h:
        response = h.client.post(f"{PREFIX}/sandboxes/demo/key-check", json={"service": "openai"})
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "system.no_sbx"


def test_key_check_env_target_from_secret_list(tmp_path: Path) -> None:
    """Пользовательский ключ: адрес — первый хост записи, привязка — схема заголовка."""
    stub = StubClient()
    stub.add_sandbox("demo")
    stub.custom.append(
        CustomSecretInfo(
            scope="global",
            targets=["api.example.com"],
            env="API_KEY",
            placeholder="ph",
            value="(stored)",
            header_binding="X-Api-Key",
        )
    )
    with Harness(tmp_path, client=cast(SbxApi, stub)) as h:
        response = h.client.post(f"{PREFIX}/sandboxes/demo/key-check", json={"env": "API_KEY"})
        assert response.status_code == 202
        done = h.wait_op(response.json()["id"])
        assert done is not None and done.status is OperationStatus.SUCCEEDED
        assert done.steps[0].detail == {
            "target": {
                "kind": "custom",
                "name": "API_KEY",
                "url": "https://api.example.com/",
                "env": "API_KEY",
                "header": "X-Api-Key:",
            }
        }
