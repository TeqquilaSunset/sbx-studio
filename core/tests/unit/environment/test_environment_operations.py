"""Операции ключей: secret.set и secret.remove (FR-SEC-02, FR-SEC-04, FR-GEN-01)."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable
from pathlib import Path
from typing import cast

from sbx_studio.environment.operations import SecretService
from sbx_studio.environment.secret_removal import SbxSecretRemoveSource
from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.secrets import CustomSecretSpec, set_custom_secret_args
from sbx_studio.sbx.models import CustomSecretInfo, SecretsList
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.scrubber import SecretScrubber

MARKER = "sk-secret-MARKER-1234567890abcdef"
MENU_WITH_TARGET = (
    "Remove which secret?\r\n"
    "  1. OTHER_KEY  other-placeholder  custom · (global)\r\n"
    "  2. API_KEY  ph-1  custom · (global)\r\n"
    "Choice [1-2]: "
)
CONFIRM = "Remove custom secret API_KEY  ph-1 (global)? (y/N)"


class StubClient:
    """Заглушка SbxApi: пользовательские ключи в памяти, вызовы записываются."""

    def __init__(self) -> None:
        self.custom: list[CustomSecretInfo] = []
        self.calls: list[tuple[object, ...]] = []
        self.set_error: Exception | None = None
        self.set_result: list[CustomSecretInfo] | None = None
        self.echo_value = True

    def list_secrets(self, sandbox: str | None = None, *, on_output: object = None) -> SecretsList:
        del on_output
        self.calls.append(("ls", sandbox))
        items = [item.model_copy(deep=True) for item in self.custom]
        if sandbox is not None:
            items = [item for item in items if item.scope == sandbox]
        return SecretsList(custom_secrets=items)

    def set_custom_secret(
        self,
        spec: CustomSecretSpec,
        value: str,
        *,
        on_output: Callable[[str, str], None] | None = None,
    ) -> list[CustomSecretInfo]:
        self.calls.append(("set", spec, value))
        if on_output is not None and self.echo_value:
            # Худший случай: заглушка печатает значение в вывод — оно должно скрыться.
            on_output("stdout", f"stored secret {value}")
        if self.set_error is not None:
            raise self.set_error
        if self.set_result is not None:
            return [item.model_copy(deep=True) for item in self.set_result]
        scope = spec.sandbox or "global"
        placeholder = spec.placeholder or "generated-placeholder"
        item = CustomSecretInfo(
            scope=scope,
            targets=list(spec.hosts),
            env=spec.env,
            placeholder=placeholder,
            value="(stored)",
        )
        self.custom = [c for c in self.custom if not (c.env == item.env and c.scope == scope)]
        self.custom.append(item)
        return [item.model_copy(deep=True)]

    def cancel_active(self) -> int:
        return 0


class FakeSession:
    def __init__(
        self,
        source: FakeSource,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> None:
        self.source = source
        self.on_output = on_output
        self.on_exit = on_exit
        self.written: list[str] = []
        self.ctrl_c_calls = 0
        self.close_calls = 0
        self._alive = True
        self._exit_code: int | None = None

    def emit(self, text: str) -> None:
        self.on_output(text)

    def finish(self, code: int) -> None:
        if not self._alive:
            return
        self._exit_code = code
        self._alive = False
        self.on_exit(code)

    def write(self, text: str) -> None:
        self.written.append(text)
        if text == "y\r":
            if self.source.exit_code == 0 and self.source.on_remove is not None:
                self.source.on_remove()
            self.finish(self.source.exit_code)
        elif text.endswith("\r") and text[:-1].isdigit() and self.source.confirm is not None:
            self.emit(self.source.confirm)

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


class FakeSource:
    """Источник сеансов удаления: записанный диалог или ожидание отмены."""

    def __init__(
        self,
        *,
        menu: str | None = MENU_WITH_TARGET,
        confirm: str | None = CONFIRM,
        exit_code: int = 0,
        on_remove: Callable[[], None] | None = None,
        block: bool = False,
    ) -> None:
        self.menu = menu
        self.confirm = confirm
        self.exit_code = exit_code
        self.on_remove = on_remove
        self.block = block
        self.opened = threading.Event()
        self.session: FakeSession | None = None
        self.sandbox: str | None = "unset"

    def open(
        self,
        *,
        sandbox: str | None,
        on_output: Callable[[str], None],
        on_exit: Callable[[int | None], None],
    ) -> FakeSession:
        self.sandbox = sandbox
        self.session = FakeSession(self, on_output, on_exit)
        self.opened.set()
        if not self.block and self.menu is not None:
            self.session.emit(self.menu)
        return self.session


def _setup(
    tmp_path: Path,
    *,
    source: FakeSource | None = None,
    use_source: bool = True,
) -> tuple[SecretService, StubClient, OperationEngine]:
    bus = EventBus()
    engine = OperationEngine(
        bus,
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=4.0,
    )
    client = StubClient()
    removal = source if source is not None else (FakeSource() if use_source else None)
    service = SecretService(
        client=cast(SbxApi, client),
        engine=engine,
        removal_source=removal,
    )
    return service, client, engine


def _files_with_marker(root: Path, marker: str) -> list[Path]:
    leaked: list[Path] = []
    for path in root.rglob("*"):
        if path.is_file() and marker in path.read_bytes().decode("utf-8", errors="replace"):
            leaked.append(path)
    return leaked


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


def _handler_contains(
    service: SecretService, engine: OperationEngine, op_id: str, marker: str
) -> bool:
    handler = engine._ops[op_id].handler
    return _closure_holds(handler, marker, skip=service)


def _item(
    *,
    scope: str = "global",
    env: str = "API_KEY",
    placeholder: str = "ph-1",
    targets: list[str] | None = None,
) -> CustomSecretInfo:
    return CustomSecretInfo(
        scope=scope,
        targets=targets or ["api.example.com"],
        env=env,
        placeholder=placeholder,
        value="(stored)",
    )


async def test_secret_set_steps_value_only_in_memory(tmp_path: Path) -> None:
    service, client, engine = _setup(tmp_path)

    op = service.submit_set(
        hosts=["api.example.com", "*.other.com"],
        env="API_KEY",
        headers=["X-Api-Key"],
        value=MARKER,
        placeholder="ph-1",
    )
    assert op.type == "secret.set"
    assert op.title.code == "op.secret.set"
    assert op.title.params == {"env": "API_KEY"}
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "set", "verify"]
    assert [step.status for step in done.steps] == [
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
    ]
    set_calls = [call for call in client.calls if call[0] == "set"]
    assert len(set_calls) == 1
    spec = set_calls[0][1]
    assert isinstance(spec, CustomSecretSpec)
    assert spec.hosts == ("api.example.com", "*.other.com")
    assert spec.env == "API_KEY"
    assert spec.headers == ("X-Api-Key",)
    assert spec.placeholder == "ph-1"
    assert set_calls[0][2] == MARKER
    assert MARKER not in " ".join(set_custom_secret_args(spec))

    lines = [line.text for line in engine.logs.read(op.id).lines]
    assert any("writing custom secret for API_KEY to 2 host(s)" in text for text in lines)
    assert all(MARKER not in text for text in lines)
    assert any("***" in text for text in lines)
    assert MARKER not in done.model_dump_json()
    assert _files_with_marker(tmp_path, MARKER) == []
    assert engine.scrubber.contains_registered(MARKER) is False


async def test_secret_set_value_is_released_from_handler(tmp_path: Path) -> None:
    """После операции замыкание обработчика не держит введённое значение (NFR-SEC-07)."""
    service, _client, engine = _setup(tmp_path)

    op = service.submit_set(hosts=["api.example.com"], env="API_KEY", value=MARKER)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert done.params is None
    assert MARKER not in done.model_dump_json()
    assert _handler_contains(service, engine, op.id, MARKER) is False
    assert _files_with_marker(tmp_path, MARKER) == []


async def test_secret_set_invalid_spec_fails_before_cli(tmp_path: Path) -> None:
    service, client, engine = _setup(tmp_path)

    op = service.submit_set(hosts=["api.example.com"], env="1BAD", value=MARKER)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "secret.invalid_spec"
    assert done.error.params == {"field": "env"}
    assert done.steps[0].status is StepStatus.FAILED
    assert not any(call[0] == "set" for call in client.calls)
    assert _files_with_marker(tmp_path, MARKER) == []


async def test_secret_set_invalid_hosts_fails_with_field(tmp_path: Path) -> None:
    service, _client, engine = _setup(tmp_path)

    op = service.submit_set(hosts=["https://bad.example.com"], env="API_KEY", value="value-1234")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "secret.invalid_spec"
    assert done.error.params == {"field": "hosts"}


async def test_secret_set_verify_fails_when_list_misses_key(tmp_path: Path) -> None:
    service, client, engine = _setup(tmp_path)
    client.set_result = []

    op = service.submit_set(hosts=["api.example.com"], env="API_KEY", value=MARKER)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "secret.set_failed"
    assert done.error.params == {"env": "API_KEY"}
    assert done.steps[-1].status is StepStatus.FAILED


async def test_secret_set_cli_error_fails_step(tmp_path: Path) -> None:
    service, client, engine = _setup(tmp_path)
    client.set_error = SbxError(
        "sbx.command_failed",
        {"args": ["secret", "set-custom", "--value-stdin"], "exitCode": 1},
        "secret set-custom failed",
        exit_code=1,
    )

    op = service.submit_set(hosts=["api.example.com"], env="API_KEY", value=MARKER)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None and done.error.code == "sbx.command_failed"
    assert done.steps[1].status is StepStatus.FAILED
    assert _files_with_marker(tmp_path, MARKER) == []


async def test_secret_remove_success_and_no_terminal_output_in_log(tmp_path: Path) -> None:
    source = FakeSource()
    service, client, engine = _setup(tmp_path, source=source)
    client.custom = [_item()]
    source.on_remove = lambda: client.custom.clear()

    op = service.submit_remove(env="API_KEY", placeholder="ph-1")
    assert op.type == "secret.remove"
    assert op.title.code == "op.secret.remove"
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "remove", "verify"]
    assert [step.status for step in done.steps] == [
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
        StepStatus.SUCCEEDED,
    ]
    session = source.session
    assert session is not None
    assert session.written == ["2\r", "y\r"]
    assert session.close_calls == 1
    lines = [line.text for line in engine.logs.read(op.id).lines]
    joined = "\n".join(lines)
    assert "Remove which secret" not in joined
    assert "other-placeholder" not in joined
    assert "ph-1" not in joined


async def test_secret_remove_not_found_fails_without_pty(tmp_path: Path) -> None:
    source = FakeSource()
    service, _client, engine = _setup(tmp_path, source=source)

    op = service.submit_remove(env="MISSING")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "secret.not_found"
    assert done.error.params == {"env": "MISSING"}
    assert source.session is None
    assert done.steps[0].status is StepStatus.FAILED


async def test_secret_remove_failed_in_menu_gives_hint(tmp_path: Path) -> None:
    source = FakeSource(menu="Remove which secret?\r\n  1. OTHER_KEY  x  custom\r\nChoice [1-1]: ")
    service, client, engine = _setup(tmp_path, source=source)
    client.custom = [_item()]

    op = service.submit_remove(env="API_KEY", placeholder="ph-1")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "secret.remove_failed"
    assert done.error.params == {"reason": "not_in_menu"}
    assert done.error.hints == ["secret.hint.manual_remove"]
    assert done.steps[1].status is StepStatus.FAILED
    session = source.session
    assert session is not None and session.close_calls == 1


async def test_secret_remove_verify_failure_gives_hint(tmp_path: Path) -> None:
    source = FakeSource()  # диалог успешен, но ключ в заглушке остаётся
    service, client, engine = _setup(tmp_path, source=source)
    client.custom = [_item()]

    op = service.submit_remove(env="API_KEY", placeholder="ph-1")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "secret.remove_failed"
    assert done.error.hints == ["secret.hint.manual_remove"]
    assert done.steps[-1].status is StepStatus.FAILED


async def test_secret_remove_unsupported_without_source(tmp_path: Path) -> None:
    service, client, engine = _setup(tmp_path, use_source=False)
    client.custom = [_item()]

    op = service.submit_remove(env="API_KEY", placeholder="ph-1")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "secret.remove_unsupported"
    assert done.error.hints == ["secret.hint.manual_remove"]
    assert done.steps[1].status is StepStatus.FAILED


async def test_cancel_during_remove_closes_session(tmp_path: Path) -> None:
    source = FakeSource(menu=None, block=True)
    service, client, engine = _setup(tmp_path, source=source)
    client.custom = [_item()]

    op = service.submit_remove(env="API_KEY", placeholder="ph-1")
    assert await asyncio.to_thread(source.opened.wait, 3)
    assert engine.cancel(op.id) is not None
    done = await engine.wait_terminal(op.id, timeout=5)

    assert done.status is OperationStatus.INTERRUPTED
    session = source.session
    assert session is not None
    assert session.ctrl_c_calls >= 1
    assert session.close_calls >= 1
    assert session.is_alive() is False


def test_source_args_include_sandbox() -> None:
    source = SbxSecretRemoveSource(executable="sbx")
    assert source.remove_args() == ["sbx", "secret", "rm"]
    assert source.remove_args("demo") == ["sbx", "secret", "rm", "--sandbox", "demo"]
