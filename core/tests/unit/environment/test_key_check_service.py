"""Служба проверки ключа: цели, вердикты, пропуски запроса и ошибки (FR-SEC-05, T-3.8.1)."""

from __future__ import annotations

from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.environment.key_check import (
    CHECK_STEPS,
    KeyCheckService,
    KeyCheckTarget,
    normalize_key_header,
)
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.sandboxes import SandboxProbeResult
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import CustomSecretInfo, SandboxInfo, SecretsList
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


class StubClient:
    """Заглушка SbxApi: песочницы, ключи и готовый исход запроса из песочницы."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.custom: list[CustomSecretInfo] = []
        self.probe_calls: list[dict[str, Any]] = []
        self.inspect_calls: list[str] = []
        self.list_secrets_calls: list[str | None] = []
        self.probe_result: SandboxProbeResult = SandboxProbeResult(
            exit_code=0, http_code=200, body=None
        )
        self.probe_error: Exception | None = None

    def add_sandbox(self, name: str, *, state: str = "running") -> None:
        self.infos[name] = SandboxInfo(id=f"id-{name}", name=name, state=state)

    def inspect(self, name: str, *, on_output: Any = None) -> SandboxInfo:
        del on_output
        self.inspect_calls.append(name)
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
        del on_output
        self.list_secrets_calls.append(sandbox)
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
        if self.probe_error is not None:
            raise self.probe_error
        return self.probe_result

    def cancel_active(self) -> int:
        return 0


def _make_engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=1.0,
    )


def _make_library(tmp_path: Path) -> LibraryService:
    library = LibraryService(SettingsStore(tmp_path / "settings.json"))
    library.create_library(tmp_path / "lib")
    return library


def write_provider(
    library: LibraryService,
    name: str,
    *,
    env: str | None = "CORP_API_KEY",
    header: str | None = None,
    endpoint: str = "https://corp.example.test/v1",
) -> None:
    lines = ["schema: 1", "title: Corp", f"endpoint: {endpoint}"]
    if env is not None or header is not None:
        lines.append("auth:")
    if env is not None:
        lines += ["  secret:", f"    env: {env}"]
    if header is not None:
        lines.append("  header: " + '"' + header + '"')
    path = library.current().root / "providers" / f"{name}.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _setup(tmp_path: Path, client: Any) -> tuple[KeyCheckService, OperationEngine, LibraryService]:
    engine = _make_engine(tmp_path)
    library = _make_library(tmp_path)
    service = KeyCheckService(client=cast(SbxApi, client), engine=engine, library=library)
    return service, engine, library


def test_normalize_key_header_adds_colon() -> None:
    assert normalize_key_header("Authorization") == "Authorization:"
    assert normalize_key_header("X-Api-Key:") == "X-Api-Key:"
    assert normalize_key_header("Authorization: Bearer") == "Authorization: Bearer"


def test_provider_target_from_library(tmp_path: Path) -> None:
    client = StubClient()
    client.add_sandbox("demo")
    service, _engine, library = _setup(tmp_path, client)
    write_provider(library, "corp")
    write_provider(library, "custom", env="KEY", header="X-Api-Key:", endpoint="https://c.test/v1/")

    target = service.resolve_target("demo", provider="corp")
    assert target == KeyCheckTarget(
        kind="provider",
        name="corp",
        url="https://corp.example.test/v1/models",
        env="CORP_API_KEY",
        header="Authorization: Bearer",
    )

    custom = service.resolve_target("demo", provider="custom")
    assert custom.url == "https://c.test/v1/models"
    assert custom.header == "X-Api-Key:"


def test_service_target_from_catalog(tmp_path: Path) -> None:
    client = StubClient()
    client.add_sandbox("demo")
    service, _engine, _lib = _setup(tmp_path, client)

    target = service.resolve_target("demo", service="openai")
    # Сервисный ключ прокси подставляет сам: переменной и заголовка нет.
    assert target == KeyCheckTarget(
        kind="service", name="openai", url="https://api.openai.com/v1/models"
    )

    for service_name, expected_code in (
        ("ghost", "secret.service_unknown"),
        ("devin", "secret.service_uncheckable"),
    ):
        with pytest.raises(CodeError) as caught:
            service.resolve_target("demo", service=service_name)
        assert caught.value.body.code == expected_code, service_name


def test_env_target_from_secret_list(tmp_path: Path) -> None:
    client = StubClient()
    client.add_sandbox("demo")
    client.custom.append(
        CustomSecretInfo(
            scope="global",
            targets=["api.example.com", "*.other.org"],
            env="API_KEY",
            placeholder="ph",
            value="(stored)",
            header_binding="Authorization",
        )
    )
    service, _engine, _lib = _setup(tmp_path, client)

    target = service.resolve_target("demo", env="API_KEY")
    # Адрес — первый хост записи; привязка без двоеточия дополняется двоеточием.
    assert target == KeyCheckTarget(
        kind="custom",
        name="API_KEY",
        url="https://api.example.com/",
        env="API_KEY",
        header="Authorization:",
    )

    client.custom[0] = client.custom[0].model_copy(update={"header_binding": None})
    plain = service.resolve_target("demo", env="API_KEY")
    assert plain.header == "Authorization: Bearer"


def test_env_target_respects_secret_scope(tmp_path: Path) -> None:
    """Ключ чужой песочницы не подменяет область: только своя песочница или global."""
    client = StubClient()
    client.add_sandbox("demo")
    client.add_sandbox("other")
    client.custom.append(
        CustomSecretInfo(
            scope="other",
            targets=["other.example.com"],
            env="API_KEY",
            placeholder="ph",
            value="(stored)",
        )
    )
    service, _engine, _lib = _setup(tmp_path, client)

    with pytest.raises(CodeError) as caught:
        service.resolve_target("demo", env="API_KEY")
    assert caught.value.body.code == "secret.not_found_in_scope"
    assert caught.value.body.params == {"env": "API_KEY", "sandbox": "demo"}
    assert client.probe_calls == []

    client.custom.append(
        CustomSecretInfo(
            scope="global",
            targets=["global.example.com"],
            env="API_KEY",
            placeholder="ph-global",
            value="(stored)",
        )
    )
    global_target = service.resolve_target("demo", env="API_KEY")
    assert global_target.url == "https://global.example.com/"
    assert global_target.header == "Authorization: Bearer"

    client.custom.append(
        CustomSecretInfo(
            scope="demo",
            targets=["demo.example.com"],
            env="API_KEY",
            placeholder="ph-demo",
            value="(stored)",
        )
    )
    scoped_target = service.resolve_target("demo", env="API_KEY")
    assert scoped_target.url == "https://demo.example.com/"
    assert service.resolve_target("other", env="API_KEY").url == "https://other.example.com/"


def test_target_required_ambiguous_and_not_found(tmp_path: Path) -> None:
    client = StubClient()
    client.add_sandbox("demo")
    service, _engine, _lib = _setup(tmp_path, client)

    for kwargs, expected in (
        ({}, "secret.target_required"),
        ({"provider": "corp", "service": "openai"}, "secret.target_ambiguous"),
        ({"service": "openai", "env": "API_KEY"}, "secret.target_ambiguous"),
        ({"provider": "ghost"}, "provider.not_found"),
        ({"env": "MISSING_KEY"}, "secret.not_found"),
    ):
        with pytest.raises(CodeError) as caught:
            service.resolve_target("demo", **cast(Any, kwargs))
        assert caught.value.body.code == expected, kwargs


def test_sandbox_must_be_found_and_running(tmp_path: Path) -> None:
    client = StubClient()
    client.add_sandbox("stopped-one", state="stopped")
    client.custom.append(
        CustomSecretInfo(
            scope="global",
            targets=["api.example.com"],
            env="API_KEY",
            placeholder="ph",
            value="(stored)",
        )
    )
    service, _engine, _lib = _setup(tmp_path, client)

    with pytest.raises(CodeError) as missing:
        service.resolve_target("ghost", service="openai")
    assert missing.value.body.code == "sandbox.not_found"

    with pytest.raises(CodeError) as stopped:
        service.resolve_target("stopped-one", service="openai")
    assert stopped.value.body.code == "secret.sandbox_not_running"
    assert stopped.value.body.params == {"name": "stopped-one", "state": "stopped"}
    assert stopped.value.body.hints == ["sandbox.hint.start_first"]
    assert client.probe_calls == []

    # Проверка по переменной тоже не читает список ключей и не будит песочницу.
    before = len(client.list_secrets_calls)
    with pytest.raises(CodeError) as stopped_env:
        service.resolve_target("stopped-one", env="API_KEY")
    assert stopped_env.value.body.code == "secret.sandbox_not_running"
    assert stopped_env.value.body.hints == ["sandbox.hint.start_first"]
    assert len(client.list_secrets_calls) == before
    assert client.probe_calls == []


def test_without_client_answers_no_sbx(tmp_path: Path) -> None:
    engine = _make_engine(tmp_path)
    library = _make_library(tmp_path)
    service = KeyCheckService(client=None, engine=engine, library=library)
    with pytest.raises(CodeError) as caught:
        service.resolve_target("demo", service="openai")
    assert caught.value.body.code == "system.no_sbx"


async def _run_check(
    tmp_path: Path,
    client: StubClient,
    *,
    target_kwargs: dict[str, Any] | None = None,
) -> tuple[Any, Any, StubClient]:
    service, engine, _lib = _setup(tmp_path, client)
    client.add_sandbox("demo")
    target = service.resolve_target("demo", **(target_kwargs or {"service": "openai"}))
    op = service.submit_check("demo", target)
    assert op.type == "secret.check"
    assert op.title.code == "op.secret.check"
    return op, await engine.wait_terminal(op.id), client


async def test_check_verdicts_are_data_not_failure(tmp_path: Path) -> None:
    """Любой вердикт — данные шага verdict: операция успешна (200/401/403/000/500)."""
    cases = [
        (0, "200\n", "ok", StepStatus.SUCCEEDED),
        (0, "401\n", "invalid", StepStatus.FAILED),
        (0, "403\n", "network", StepStatus.FAILED),
        (0, "000\n", "unresolved", StepStatus.FAILED),
        (0, "500\n", "unknown", StepStatus.FAILED),
    ]
    for exit_code, stdout, verdict, verdict_status in cases:
        workdir = tmp_path / f"case-{verdict}"
        workdir.mkdir()
        client = StubClient()
        client.probe_result = SandboxProbeResult(
            exit_code=exit_code, http_code=int(stdout[:3]), body=None
        )
        _op, done, _client = await _run_check(workdir, client)
        assert done.status is OperationStatus.SUCCEEDED, verdict
        assert [step.id for step in done.steps] == list(CHECK_STEPS)
        verdict_step = done.steps[2]
        assert verdict_step.status is verdict_status, verdict
        assert verdict_step.detail == {"verdict": verdict, "httpCode": int(stdout[:3])}, verdict
        assert done.steps[0].status is StepStatus.SUCCEEDED
        assert done.steps[0].detail is not None
        assert done.steps[0].detail["target"]["kind"] == "service"


async def test_check_request_skips_without_curl_or_env(tmp_path: Path) -> None:
    client = StubClient()
    client.probe_result = SandboxProbeResult(exit_code=4, http_code=None, body=None)
    _op, done, _client = await _run_check(tmp_path, client)
    assert done.status is OperationStatus.SUCCEEDED
    assert done.steps[1].status is StepStatus.SKIPPED
    assert done.steps[1].detail == {"reason": "no_curl"}
    assert done.steps[2].detail == {"verdict": "unknown", "httpCode": None}

    workdir = tmp_path / "no-env"
    workdir.mkdir()
    client2 = StubClient()
    client2.probe_result = SandboxProbeResult(exit_code=3, http_code=None, body=None)
    _op, done2, _c2 = await _run_check(workdir, client2)
    assert done2.steps[1].detail == {"reason": "no_env"}
    assert done2.steps[2].detail == {"verdict": "unknown", "httpCode": None}


async def test_check_cli_failure_fails_operation(tmp_path: Path) -> None:
    client = StubClient()
    client.probe_error = SbxError("sbx.command_failed", {"exitCode": 125}, "exec failed")
    _op, done, _client = await _run_check(tmp_path, client)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None and done.error.code == "secret.check_failed"
    assert done.steps[1].status is StepStatus.FAILED


async def test_check_cli_failure_keeps_output_exit_code_and_hints(tmp_path: Path) -> None:
    """Сбой пробы сохраняет вывод CLI (через сокрытие), код выхода, причину и подсказку."""
    secret_value = "sk-check-MARKER-1234567890"
    client = StubClient()
    client.add_sandbox("demo")
    service, engine, _lib = _setup(tmp_path, client)
    assert engine.scrubber.register(secret_value)
    client.probe_error = SbxError(
        "sbx.command_failed",
        {"args": ["exec", "demo", "--", "sh", "-c", "curl"], "exitCode": 125},
        "exec failed",
        raw=f"error: daemon unavailable: {secret_value}\n",
        exit_code=125,
    )

    target = service.resolve_target("demo", service="openai")
    op = service.submit_check("demo", target)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "secret.check_failed"
    assert done.error.output == "error: daemon unavailable: ***\n"
    assert done.error.params["exitCode"] == 125
    assert done.error.hints == ["cli.daemon_unavailable.action"]
    assert [issue.code for issue in done.error.details] == ["cli.daemon_unavailable.cause"]
    assert done.steps[1].status is StepStatus.FAILED
    log_text = "\n".join(line.text for line in engine.logs.read(op.id).lines)
    assert secret_value not in log_text
    assert secret_value not in done.model_dump_json()


async def test_check_operation_does_not_probe_stopped_sandbox(tmp_path: Path) -> None:
    """Песочница остановилась после подачи — операция не будит её запросом."""
    client = StubClient()
    client.add_sandbox("demo")
    service, engine, _lib = _setup(tmp_path, client)
    target = service.resolve_target("demo", service="openai")
    client.infos["demo"] = SandboxInfo(id="id-demo", name="demo", state="stopped")

    op = service.submit_check("demo", target)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None and done.error.code == "secret.sandbox_not_running"
    assert done.error.params == {"name": "demo", "state": "stopped"}
    assert done.error.hints == ["sandbox.hint.start_first"]
    assert done.steps[0].status is StepStatus.FAILED
    assert client.probe_calls == []


async def test_check_probe_receives_names_not_values(tmp_path: Path) -> None:
    """В вызове адаптера — только адрес, схема заголовка и имя переменной (NFR-SEC-07)."""
    client = StubClient()
    service, engine, library = _setup(tmp_path, client)
    write_provider(library, "corp")
    client.add_sandbox("demo")
    target = service.resolve_target("demo", provider="corp")
    op = service.submit_check("demo", target)
    await engine.wait_terminal(op.id)
    assert len(client.probe_calls) == 1
    call = client.probe_calls[0]
    assert call == {
        "sandbox": "demo",
        "url": "https://corp.example.test/v1/models",
        "header": "Authorization: Bearer",
        "env": "CORP_API_KEY",
        "with_body": False,
    }


async def test_check_demo_answers_synthetic_verdict(tmp_path: Path) -> None:
    """Демо: вердикт по имени песочницы из подделки, без CLI (demo-tls — running)."""
    engine = _make_engine(tmp_path)
    library = _make_library(tmp_path)
    client = FakeSbx(RecordStore(FIXTURES))
    service = KeyCheckService(client=cast(SbxApi, client), engine=engine, library=library)
    target = service.resolve_target("demo-tls", service="openai")
    op = service.submit_check("demo-tls", target)
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert done.steps[2].detail == {"verdict": "ok", "httpCode": 200}
