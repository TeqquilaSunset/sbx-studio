"""Операции сервисных ключей и OAuth: шаги, конфликты, демо-отказ, сокрытие значения."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable
from pathlib import Path
from typing import cast

import pytest

from sbx_studio.environment.operations import SecretService
from sbx_studio.environment.secret_oauth import (
    OauthCancelled,
    OauthPty,
    OauthSource,
    run_service_oauth,
)
from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.secrets import ServiceSecretSpec
from sbx_studio.sbx.models import CustomSecretInfo, SecretInfo, SecretsList
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber

MARKER = "sk-service-MARKER-1234567890abcdef"
OAUTH_URL = "https://accounts.example.com/oauth/signin?code=abc123"


class StubClient:
    """Заглушка SbxApi: сервисные и пользовательские ключи в памяти."""

    def __init__(self) -> None:
        self.services: list[SecretInfo] = []
        self.custom: list[CustomSecretInfo] = []
        self.service_calls: list[tuple[ServiceSecretSpec, str | None]] = []
        self.fail_service: str | None = None

    def list_secrets(self, sandbox: str | None = None, *, on_output: object = None) -> SecretsList:
        del on_output
        if sandbox is not None:
            services = [item for item in self.services if item.scope == sandbox]
            custom = [item for item in self.custom if item.scope == sandbox]
        else:
            services = list(self.services)
            custom = list(self.custom)
        return SecretsList(secrets=services, custom_secrets=custom)

    def set_service_secret(
        self, spec: ServiceSecretSpec, value: str | None, *, on_output: object = None
    ) -> None:
        self.service_calls.append((spec, value))
        if self.fail_service == spec.service:
            raise SbxError(
                "sbx.command_failed",
                {"args": ["secret", "set", spec.service], "exitCode": 1},
                "service secret failed",
            )
        self.services = [item for item in self.services if item.name != spec.service]
        self.services.append(SecretInfo(scope="global", type="service", name=spec.service))

    def set_custom_secret(
        self, spec: object, value: str | None, *, on_output: object = None
    ) -> list[CustomSecretInfo]:
        raise NotImplementedError

    def cancel_active(self) -> int:
        return 0


class FakeOauthSession:
    """Сеанс OAuth-подделки: строки вывода, Ctrl+C, закрытие, код выхода."""

    def __init__(
        self,
        source: FakeOauthSource,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> None:
        self.source = source
        self.on_output = on_output
        self.on_exit = on_exit
        self.ctrl_c_calls = 0
        self.close_calls = 0
        self._alive = True
        self._exit_code: int | None = None

    def start(self) -> None:
        """Печатает строки записи; без блокировки сразу завершается."""
        for line in self.source.lines:
            self.on_output(line + "\r\n")
        if not self.source.block:
            if self.source.exit_code == 0 and self.source.store is not None:
                # Настоящий CLI сам записывает ключ при успешном входе.
                self.source.store()
            self.finish(self.source.exit_code)

    def finish(self, code: int) -> None:
        if not self._alive:
            return
        self._exit_code = code
        self._alive = False
        self.on_exit(code)

    def write(self, text: str) -> None:
        del text

    def ctrl_c(self) -> None:
        self.ctrl_c_calls += 1
        self.finish(0)

    def close(self) -> None:
        self.close_calls += 1
        self._alive = False

    def is_alive(self) -> bool:
        return self._alive

    def exit_code(self) -> int | None:
        return self._exit_code


class FakeOauthSource:
    """Источник сеансов OAuth: вывод, код выхода, блокировка до Ctrl+C."""

    def __init__(
        self,
        *,
        lines: list[str] | None = None,
        exit_code: int = 0,
        block: bool = False,
        store: Callable[[], None] | None = None,
    ) -> None:
        self.lines = lines if lines is not None else [f"Sign in: {OAUTH_URL}"]
        self.exit_code = exit_code
        self.block = block
        self.store = store
        self.opened = threading.Event()
        self.session: FakeOauthSession | None = None

    def open(
        self,
        *,
        service: str,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> OauthPty:
        del service
        self.session = FakeOauthSession(self, on_output, on_exit)
        self.opened.set()
        self.session.start()
        return self.session


class DemoOauthFailing:
    """Источник демо-режима: настоящий sbx отсутствует — отказ как у записей."""

    def open(self, *, service: str, on_output: object, on_exit: object) -> OauthPty:
        del on_output, on_exit
        raise SbxError(
            "sbx.demo_no_record",
            {"args": ["secret", "set", service, "--oauth"]},
            f"fake sbx: oauth for {service} is unavailable in demo",
        )


def _engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=4.0,
    )


def _service(
    tmp_path: Path,
    client: StubClient | None = None,
    *,
    oauth_source: OauthSource | None = None,
    environ: dict[str, str] | None = None,
) -> tuple[SecretService, StubClient, OperationEngine]:
    engine = _engine(tmp_path)
    stub = client if client is not None else StubClient()
    service = SecretService(
        client=cast(SbxApi, stub),
        engine=engine,
        oauth_source=oauth_source,
        environ=environ if environ is not None else {"OPENAI_API_KEY": MARKER},
    )
    return service, stub, engine


def _files_with_marker(root: Path, marker: str) -> list[Path]:
    return [
        path
        for path in root.rglob("*")
        if path.is_file() and marker in path.read_bytes().decode("utf-8", errors="replace")
    ]


def _closure_holds(handler: object, marker: str, *, skip: object | None = None) -> bool:
    """Ищет маркер в замыкании обработчика, не обходя саму службу и функции."""
    seen: set[int] = set()

    def scan(obj: object) -> bool:
        if obj is skip or id(obj) in seen:
            return False
        seen.add(id(obj))
        if isinstance(obj, str):
            return marker in obj
        if isinstance(obj, (bytes, bytearray)):
            return marker.encode() in obj
        if isinstance(obj, dict):
            return any(scan(key) or scan(value) for key, value in obj.items())
        if isinstance(obj, (list, tuple, set, frozenset)):
            return any(scan(item) for item in obj)
        if obj is None or isinstance(obj, (bool, int, float)) or callable(obj):
            return False
        if isinstance(obj, type):
            return False
        for slot in getattr(type(obj), "__slots__", ()):
            if hasattr(obj, slot) and scan(getattr(obj, slot)):
                return True
        if hasattr(obj, "__dict__"):
            return any(scan(value) for value in vars(obj).values())
        return False

    for cell in getattr(handler, "__closure__", None) or ():
        try:
            content = cell.cell_contents
        except ValueError:
            continue
        if scan(content):
            return True
    return False


async def test_service_set_success_steps_and_value_hidden(tmp_path: Path) -> None:
    service, stub, engine = _service(tmp_path)

    op = await service.submit_service_set(service="anthropic", value=MARKER)
    assert op.type == "secret.set"
    assert op.title.code == "op.secret.set_service"
    assert op.title.params == {"service": "anthropic"}
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "set", "verify"]
    assert done.steps[0].detail == {"stored": False}
    assert len(stub.service_calls) == 1
    spec, value = stub.service_calls[0]
    assert spec.service == "anthropic" and spec.force is False
    assert value == MARKER
    assert MARKER not in done.model_dump_json()
    for line in engine.logs.read(op.id).lines:
        assert MARKER not in line.text
    assert _files_with_marker(tmp_path, MARKER) == []


async def test_service_set_value_is_released_from_handler(tmp_path: Path) -> None:
    """После операции замыкание обработчика не держит введённое значение (NFR-SEC-07)."""
    service, _stub, engine = _service(tmp_path, environ={})

    op = await service.submit_service_set(service="anthropic", value=MARKER)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert done.params is None
    assert MARKER not in done.model_dump_json()
    assert _closure_holds(engine._ops[op.id].handler, MARKER, skip=service) is False
    assert _files_with_marker(tmp_path, MARKER) == []


async def test_service_set_conflict_at_submit_and_force_replace(tmp_path: Path) -> None:
    stub = StubClient()
    stub.services.append(SecretInfo(scope="global", type="service", name="anthropic"))
    service, _stub, engine = _service(tmp_path, stub)

    with pytest.raises(CodeError) as caught:
        await service.submit_service_set(service="anthropic", value=MARKER, force=False)
    assert caught.value.body.code == "secret.service_exists"
    assert stub.service_calls == []

    replaced = await service.submit_service_set(service="anthropic", value=MARKER, force=True)
    done = await engine.wait_terminal(replaced.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert done.steps[0].detail == {"stored": True}
    assert stub.service_calls[-1][0].force is True


async def test_service_set_unknown_service_rejected_before_operation(tmp_path: Path) -> None:
    service, stub, _engine = _service(tmp_path)
    with pytest.raises(CodeError) as caught:
        await service.submit_service_set(service="not-a-service", value="x")
    assert caught.value.body.code == "secret.service_unknown"
    assert stub.service_calls == []


async def test_service_set_command_source_has_no_value(tmp_path: Path) -> None:
    service, stub, engine = _service(tmp_path)

    op = await service.submit_service_set(
        service="github", source="command", source_command="gh auth token"
    )
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    spec, value = stub.service_calls[0]
    assert spec.command == "gh auth token"
    assert value is None


async def test_oauth_unsupported_service_rejected(tmp_path: Path) -> None:
    service, _stub, _engine = _service(tmp_path, oauth_source=FakeOauthSource())
    with pytest.raises(CodeError) as caught:
        service.submit_oauth(service="github")
    assert caught.value.body.code == "secret.oauth_unsupported"


async def test_oauth_success_puts_login_url_into_start_step(tmp_path: Path) -> None:
    stub = StubClient()
    source = FakeOauthSource(
        store=lambda: stub.set_service_secret(ServiceSecretSpec(service="openai"), None)
    )
    service, _stub, engine = _service(tmp_path, stub, oauth_source=source)

    op = service.submit_oauth(service="openai")
    assert op.type == "secret.oauth"
    assert op.title.code == "op.secret.oauth"
    assert op.title.params == {"service": "openai"}
    done = await engine.wait_terminal(op.id, timeout=10.0)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["start", "wait", "verify"]
    assert done.steps[0].detail.get("url") == OAUTH_URL
    assert done.steps[0].status is StepStatus.SUCCEEDED
    assert any(item.name == "openai" for item in stub.services)
    # Вывод терминала в журнал не пишется.
    log_text = "\n".join(line.text for line in engine.logs.read(op.id).lines)
    assert OAUTH_URL not in log_text
    assert "Sign in" not in log_text


async def test_oauth_demo_source_fails_operation_with_no_record(tmp_path: Path) -> None:
    service, _stub, engine = _service(tmp_path, oauth_source=DemoOauthFailing())

    op = service.submit_oauth(service="openai")
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None and done.error.code == "sbx.demo_no_record"
    assert done.error.params["args"] == ["secret", "set", "openai", "--oauth"]


async def test_oauth_nonzero_exit_fails_wait_step(tmp_path: Path) -> None:
    stub = StubClient()
    source = FakeOauthSource(exit_code=1)
    service, _stub, engine = _service(tmp_path, stub, oauth_source=source)

    op = service.submit_oauth(service="openai")
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None and done.error.code == "secret.oauth_failed"
    assert done.error.params["reason"] == "exit"
    assert done.steps[1].id == "wait" and done.steps[1].status is StepStatus.FAILED


async def test_oauth_cancellation_closes_session(tmp_path: Path) -> None:
    source = FakeOauthSource(block=True)
    service, _stub, engine = _service(tmp_path, oauth_source=source)

    op = service.submit_oauth(service="openai")
    await asyncio.sleep(0.1)
    assert source.opened.is_set()
    engine.cancel(op.id)
    done = await engine.wait_terminal(op.id, timeout=10.0)
    assert done.status is OperationStatus.INTERRUPTED
    assert source.session is not None
    assert source.session.ctrl_c_calls >= 1
    assert source.session.close_calls >= 1


async def test_run_service_oauth_timeout_closes_session() -> None:
    source = FakeOauthSource(block=True)
    abort = threading.Event()
    with pytest.raises(CodeError) as caught:
        await asyncio.to_thread(
            run_service_oauth, source, service="openai", cancel=abort, timeout=0.3, poll=0.02
        )
    assert caught.value.body.code == "secret.oauth_failed"
    assert caught.value.body.params["reason"] == "timeout"
    assert source.session is not None
    assert source.session.close_calls >= 1


async def test_run_service_oauth_cancelled_closes_session() -> None:
    source = FakeOauthSource(block=True)
    abort = threading.Event()
    task = asyncio.ensure_future(
        asyncio.to_thread(
            run_service_oauth, source, service="openai", cancel=abort, timeout=5.0, poll=0.02
        )
    )
    await asyncio.to_thread(source.opened.wait, 2.0)
    abort.set()
    with pytest.raises(OauthCancelled):
        await task
    assert source.session is not None
    assert source.session.ctrl_c_calls >= 1
    assert source.session.close_calls >= 1
