"""Шаг ``open`` операции запуска профиля: внешний терминал с сеансом песочницы (T-2.4.10)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.platform.terminal import TerminalError, TerminalWindow
from sbx_studio.sandboxes.terminal import TerminalSession
from sbx_studio.sbx.models import PortMapping

from .fakes import (
    LaunchClient,
    make_library,
    make_profile,
    make_service,
    mock_transport,
    template,
)

EXPECTED_HOSTS = [
    "*.models.dev:443",
    "*.opencode.ai:443",
    "models.dev:443",
    "opencode.ai:443",
]


def _step(operation: Any, step_id: str) -> Any:
    return next(step for step in operation.steps if step.id == step_id)


def _write_shell_image(library: Any, name: str = "plain") -> None:
    """Образ библиотеки с агентом ``shell``."""
    path = library.current().root / "images" / f"{name}.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        'schema: 1\ntitle: Plain\nversion: "1.0.0"\nagent:\n  kind: shell\n',
        encoding="utf-8",
    )


async def test_terminal_mode_with_opencode_image_opens_opencode_session(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        ports=[PortMapping(host_ip="127.0.0.1", host_port=4096, sandbox_port=4096)],
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    opened: list[tuple[str, TerminalSession]] = []

    def opener(name: str, session: TerminalSession) -> TerminalWindow:
        opened.append((name, session))
        return TerminalWindow(kind="windows_terminal")

    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        terminal_opener=opener,
    )
    store.create(make_profile(name="opencode-sbx", primary=None, mode="terminal"))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    open_step = _step(done, "open")
    assert open_step.status is StepStatus.SUCCEEDED
    assert open_step.detail == {
        "client": "terminal",
        "kind": "windows_terminal",
        "session": "opencode",
    }
    assert opened == [("opencode-sbx", "opencode")]


async def test_terminal_mode_with_shell_image_opens_agent_session(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [template(repository="docker.io/library/plain", tag="1.0.0")]
    client.add_sandbox(
        "plain-sbx",
        state="running",
        ports=[PortMapping(host_ip="127.0.0.1", host_port=4096, sandbox_port=4096)],
    )
    library = make_library(tmp_path)
    _write_shell_image(library)
    opened: list[tuple[str, TerminalSession]] = []

    def opener(name: str, session: TerminalSession) -> TerminalWindow:
        opened.append((name, session))
        return TerminalWindow(kind="console")

    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=library,
        terminal_opener=opener,
    )
    store.create(make_profile(image="plain", name="plain-sbx", primary=None, mode="terminal"))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    open_step = _step(done, "open")
    assert open_step.status is StepStatus.SUCCEEDED
    assert open_step.detail == {"client": "terminal", "kind": "console", "session": "agent"}
    assert opened == [("plain-sbx", "agent")]


async def test_server_mode_with_terminal_client_opens_after_wait_and_guard(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        ports=[PortMapping(host_ip="127.0.0.1", host_port=4096, sandbox_port=4096)],
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    opened: list[tuple[str, TerminalSession]] = []

    def opener(name: str, session: TerminalSession) -> TerminalWindow:
        opened.append((name, session))
        return TerminalWindow(kind="windows_terminal")

    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=401),
        terminal_opener=opener,
    )
    store.create(make_profile(name="opencode-sbx", primary=None, open_client="terminal"))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "wait").status is StepStatus.SUCCEEDED
    assert _step(done, "guard").status is StepStatus.SUCCEEDED
    open_step = _step(done, "open")
    assert open_step.status is StepStatus.SUCCEEDED
    assert open_step.detail == {
        "client": "terminal",
        "kind": "windows_terminal",
        "session": "opencode",
    }
    assert opened == [("opencode-sbx", "opencode")]


async def test_missing_terminal_opener_marks_open_skipped_as_demo(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        ports=[PortMapping(host_ip="127.0.0.1", host_port=4096, sandbox_port=4096)],
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    opened: list[tuple[str, TerminalSession]] = []

    def opener(name: str, session: TerminalSession) -> Any:
        opened.append((name, session))
        return None

    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        terminal_opener=opener,
    )
    store.create(make_profile(name="opencode-sbx", primary=None, mode="terminal"))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    open_step = _step(done, "open")
    assert open_step.status is StepStatus.SKIPPED
    assert open_step.detail == {"client": "terminal", "reason": "demo"}
    assert opened == [("opencode-sbx", "opencode")]
    log = engine.logs.read_text(op.id)
    assert "terminal is not opened" in log


async def test_terminal_error_fails_operation_with_code_and_hint(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        ports=[PortMapping(host_ip="127.0.0.1", host_port=4096, sandbox_port=4096)],
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)

    def opener(name: str, session: TerminalSession) -> TerminalWindow:
        del name, session
        raise TerminalError("could not open terminal window: x")

    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        terminal_opener=opener,
    )
    store.create(make_profile(name="opencode-sbx", primary=None, mode="terminal"))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.terminal_failed"
    assert done.error.params == {"name": "opencode-sbx", "session": "opencode"}
    assert done.error.hints == ["launch.hint.terminal_command"]
    assert done.error.technical == "could not open terminal window: x"
    assert _step(done, "open").status is StepStatus.FAILED
    assert all(step.id != "done" for step in done.steps)


def test_service_opens_terminal_with_client_prefix_method(monkeypatch: Any, tmp_path: Path) -> None:
    """``SbxClient.prefix`` — метод: служба вызывает его и передаёт команду, а не сам метод."""
    executable = tmp_path / "sbx.exe"
    executable.write_bytes(b"")

    class Client:
        def prefix(self) -> list[str]:
            return [str(executable)]

    service, _engine, _profiles, _store = make_service(tmp_path, None)
    monkeypatch.setattr(service, "_client", Client())
    opened: dict[str, Any] = {}

    def fake_open(
        prefix: Any, name: str, session: TerminalSession, *, cwd: Path | None = None
    ) -> TerminalWindow:
        opened.update(prefix=list(prefix), name=name, session=session, cwd=cwd)
        return TerminalWindow(kind="console")

    monkeypatch.setattr("sbx_studio.launch.service.open_sandbox_terminal", fake_open)
    window = service.open_terminal("demo", "shell", cwd=tmp_path)
    assert window is not None and window.kind == "console"
    assert opened == {
        "prefix": [str(executable)],
        "name": "demo",
        "session": "shell",
        "cwd": tmp_path,
    }


def test_service_returns_none_without_real_cli(monkeypatch: Any, tmp_path: Path) -> None:
    """Демо-режим: у подделки нет ``prefix`` — окно не открывается, ошибок нет."""
    service, _engine, _profiles, _store = make_service(tmp_path, None)

    class Fake:
        pass

    monkeypatch.setattr(service, "_client", Fake())
    monkeypatch.setattr(
        "sbx_studio.launch.service.open_sandbox_terminal",
        lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("must not open")),
    )
    assert service.open_terminal("demo", "agent") is None
