"""Операции песочниц: создание, запуск, остановка, перезапуск, удаление (T-2.5.3/5/10/11)."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.events.bus import EventBus
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sandboxes import ports
from sbx_studio.sandboxes.environment import DEFAULT_NO_PROXY
from sbx_studio.sandboxes.operations import SYSTEM_SANDBOX_AGENT, SYSTEM_SANDBOX_NAME
from sbx_studio.sandboxes.service import SandboxService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import (
    PortMapping,
    SandboxInfo,
    SandboxSummary,
    TemplateImage,
    WorkspaceMount,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore


def _not_found(name: str) -> SbxError:
    return SbxError(
        "sbx.command_failed",
        {"args": ["inspect", name, "--format", "json"], "exitCode": 1},
        f"inspect {name} failed",
        raw=f"error: sandbox '{name}' not found\n",
        exit_code=1,
    )


class StubClient:
    """Подменённый клиент песочниц: хранит состояние в памяти и пишет вызовы."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.templates: list[TemplateImage] = []
        self.calls: list[tuple[str, object]] = []
        self.create_calls: list[dict[str, Any]] = []
        self.create_error: Exception | None = None
        self.start_error: Exception | None = None
        self.stop_error: Exception | None = None
        self.remove_error: Exception | None = None
        self.keep_after_remove = False
        self.create_state = "running"
        self.block_create = False
        self.create_started = threading.Event()
        self.create_release = threading.Event()
        self.cancel_active_calls = 0
        self.create_output = "Created sandbox"
        self.ports: dict[str, list[PortMapping]] = {}

    def add(
        self,
        name: str,
        *,
        state: str = "stopped",
        agent: str = "shell",
        workspace: str = "",
        additional: int = 0,
    ) -> SandboxInfo:
        info = SandboxInfo(
            id=f"id-{name}",
            name=name,
            agent=agent,
            state=state,
            workspace=workspace,
            additional_workspaces=[
                WorkspaceMount(dir=f"C:/extra-{index}", target=f"/extra-{index}", read_only=False)
                for index in range(additional)
            ],
        )
        self.infos[name] = info
        return info

    def list_sandboxes(self, *, on_output: object = None) -> list[SandboxSummary]:
        del on_output
        self.calls.append(("ls", None))
        return [
            SandboxSummary(
                name=info.name,
                agent=info.agent,
                status=info.state,
                workspaces=[info.workspace] if info.workspace else [],
            )
            for info in self.infos.values()
        ]

    def inspect(self, name: str, *, on_output: object = None) -> SandboxInfo:
        del on_output
        self.calls.append(("inspect", name))
        info = self.infos.get(name)
        if info is None:
            raise _not_found(name)
        return info.model_copy(deep=True)

    def list_all_templates(self, *, on_output: object = None) -> list[TemplateImage]:
        del on_output
        self.calls.append(("templates", None))
        return list(self.templates)

    def create_sandbox(
        self,
        name: str,
        *,
        template: str | None,
        template_pull: str = "never",
        agent: str = "shell",
        workspaces: Sequence[str] = (),
        env: Mapping[str, str] | None = None,
        cpus: int | None = None,
        memory: str | None = None,
        publish: Sequence[str] = (),
        skills: str | None = None,
        on_output: Any = None,
    ) -> SandboxInfo:
        self.create_calls.append(
            {
                "name": name,
                "template": template,
                "agent": agent,
                "workspaces": list(workspaces),
                "env": dict(env or {}),
                "cpus": cpus,
                "memory": memory,
                "publish": list(publish),
                "skills": skills,
            }
        )
        if self.block_create:
            self.create_started.set()
            self.create_release.wait(timeout=5.0)
            if self.create_release.is_set() and self.cancel_active_calls:
                raise SbxError("sbx.cancelled", {"args": []}, "create cancelled")
        if self.create_error is not None:
            raise self.create_error
        if on_output is not None:
            on_output("stdout", self.create_output)
            for key, value in (env or {}).items():
                on_output("stdout", f"env {key}={value}")
        info = self.add(
            name,
            state=self.create_state,
            agent=agent,
            workspace=workspaces[0] if workspaces else "",
        )
        return info.model_copy(deep=True)

    def start_sandbox(self, name: str, *, on_output: object = None) -> None:
        del on_output
        self.calls.append(("start", name))
        if self.start_error is not None:
            raise self.start_error
        info = self.infos.get(name)
        if info is None:
            raise _not_found(name)
        info.state = "running"

    def stop_sandbox(self, name: str, *, on_output: object = None) -> None:
        del on_output
        self.calls.append(("stop", name))
        if self.stop_error is not None:
            raise self.stop_error
        info = self.infos.get(name)
        if info is None:
            raise _not_found(name)
        info.state = "stopped"

    def remove_sandbox(self, name: str, *, on_output: object = None) -> None:
        del on_output
        self.calls.append(("remove", name))
        if self.remove_error is not None:
            raise self.remove_error
        if not self.keep_after_remove:
            self.infos.pop(name, None)

    def list_ports(self, name: str, *, on_output: object = None) -> list[PortMapping]:
        del on_output
        return list(self.ports.get(name, []))

    def publish_port(self, name: str, spec: str, *, on_output: object = None) -> list[PortMapping]:
        del name, spec, on_output
        return []

    def unpublish_port(
        self, name: str, spec: str, *, on_output: object = None
    ) -> list[PortMapping]:
        del name, spec, on_output
        return []

    def cancel_active(self) -> int:
        self.cancel_active_calls += 1
        self.create_release.set()
        return 1


def _engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
        cancel_grace=0.5,
    )


def _service(
    tmp_path: Path,
    client: StubClient | None,
    *,
    advanced_mode: bool = False,
) -> tuple[SandboxService, OperationEngine, SettingsStore]:
    engine = _engine(tmp_path)
    settings = SettingsStore(tmp_path / "settings.json")
    if advanced_mode:
        settings.update(lambda data: setattr(data, "advanced_mode", True))
    service = SandboxService(cast(SbxApi, client) if client is not None else None, engine, settings)
    return service, engine, settings


def _step(operation: Any, step_id: str) -> Any:
    return next(step for step in operation.steps if step.id == step_id)


def _assert_no_sbx(action: Callable[[], object]) -> None:
    try:
        action()
    except CodeError as error:
        assert error.body.code == "system.no_sbx"
    else:  # pragma: no cover
        raise AssertionError("expected system.no_sbx")


def test_service_without_client_reports_no_sbx(tmp_path: Path) -> None:
    service, _engine_obj, _settings = _service(tmp_path, None)
    _assert_no_sbx(lambda: service.submit_create("demo"))
    _assert_no_sbx(lambda: service.submit_start("demo"))
    _assert_no_sbx(lambda: service.submit_stop("demo"))
    _assert_no_sbx(lambda: service.submit_restart("demo"))
    _assert_no_sbx(lambda: service.submit_remove("demo"))


async def test_create_success_hides_env_values_from_log(tmp_path: Path) -> None:
    client = StubClient()
    client.templates = [
        TemplateImage(repository="docker.io/library/demo", tag="1.0.0"),
    ]
    workspace = tmp_path / "work"
    workspace.mkdir()
    service, engine, _ = _service(tmp_path, client)
    marker = "MARKER-SECRET-VALUE-12345"

    op = service.submit_create(
        "demo",
        template="docker.io/library/demo:1.0.0",
        workspaces=[str(workspace)],
        env={"API_KEY": marker, "B": "b-value"},
        cpus=2,
        memory="1g",
        publish=["127.0.0.1:14096:4096/tcp"],
    )
    assert op.type == "sandbox.create"
    assert op.object == "demo"
    assert op.title.code == "op.sandbox.create"
    assert op.title.params == {"name": "demo"}
    assert op.queue_class == "sandbox:demo"

    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "create", "verify"]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert client.create_calls == [
        {
            "name": "demo",
            "template": "docker.io/library/demo:1.0.0",
            "agent": "shell",
            "workspaces": [str(workspace)],
            # Исключения прокси с адресом привязки ядро добавляет само (CH-09).
            "env": {
                "API_KEY": marker,
                "B": "b-value",
                "NO_PROXY": DEFAULT_NO_PROXY,
                "no_proxy": DEFAULT_NO_PROXY,
            },
            "cpus": 2,
            "memory": "1g",
            "publish": ["127.0.0.1:14096:4096/tcp"],
            "skills": None,
        }
    ]
    log = engine.logs.read_text(op.id)
    assert "Created sandbox" in log
    assert marker not in log
    assert "***" in log


async def test_create_invalid_name_fails_before_cli(tmp_path: Path) -> None:
    client = StubClient()
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_create("bad_name")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sandbox.name_invalid"
    assert done.error.params == {"name": "bad_name", "reason": "characters"}
    assert client.calls == []
    assert _step(done, "check").status is StepStatus.FAILED


async def test_create_existing_name_fails(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo")
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_create("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sandbox.already_exists"
    assert done.error.params == {"name": "demo"}
    assert client.create_calls == []


async def test_create_missing_template_fails(tmp_path: Path) -> None:
    client = StubClient()
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_create("demo", template="docker.io/library/missing:1.0.0")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "template.not_found"
    assert done.error.params == {"reference": "docker.io/library/missing:1.0.0"}
    assert client.create_calls == []


async def test_create_missing_workspace_fails(tmp_path: Path) -> None:
    client = StubClient()
    service, engine, _ = _service(tmp_path, client)
    missing = tmp_path / "no-such-folder"

    op = service.submit_create("demo", workspaces=[str(missing)])
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sandbox.folder_not_found"
    assert done.error.params == {"path": str(missing)}
    assert client.create_calls == []


async def test_create_workspace_spec_checks_host_folder_only(tmp_path: Path) -> None:
    """Спецификация ``хост:цель:ro`` из мастера: на хосте проверяется только папка."""
    client = StubClient()
    service, engine, _ = _service(tmp_path, client)
    libs = tmp_path / "libs"
    libs.mkdir()
    spec = f"{libs.as_posix()}:/home/agent/libs:ro"

    done = await engine.wait_terminal(service.submit_create("demo", workspaces=[spec]).id)

    assert done.status is OperationStatus.SUCCEEDED
    assert client.create_calls[0]["workspaces"] == [spec]

    missing_host = (tmp_path / "no-such-folder").as_posix()
    failed = await engine.wait_terminal(
        service.submit_create("demo2", workspaces=[f"{missing_host}:/home/agent/ref:ro"]).id
    )
    assert failed.status is OperationStatus.FAILED
    assert failed.error is not None
    assert failed.error.code == "sandbox.folder_not_found"
    assert failed.error.params == {"path": missing_host}


async def test_create_verify_sees_stopped_state(tmp_path: Path) -> None:
    client = StubClient()
    client.create_state = "stopped"
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_create("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sandbox.not_running"
    assert done.error.params == {"state": "stopped"}


async def test_create_cancel_interrupts_operation(tmp_path: Path) -> None:
    client = StubClient()
    client.block_create = True
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_create("demo")
    for _ in range(500):
        if client.create_started.is_set():
            break
        await asyncio.sleep(0.01)
    assert client.create_started.is_set()

    engine.cancel(op.id)
    done = await engine.wait_terminal(op.id, timeout=5.0)

    assert done.status is OperationStatus.INTERRUPTED
    assert client.cancel_active_calls >= 1


async def test_create_same_name_waits_for_previous_operation(tmp_path: Path) -> None:
    client = StubClient()
    client.block_create = True
    service, engine, _ = _service(tmp_path, client)

    first = service.submit_create("demo")
    for _ in range(500):
        if client.create_started.is_set():
            break
        await asyncio.sleep(0.01)
    assert client.create_started.is_set()

    second = service.submit_create("demo")
    await asyncio.sleep(0.05)

    assert second.queue_class == first.queue_class == "sandbox:demo"
    queued = engine.get(second.id)
    assert queued is not None
    assert queued.status is OperationStatus.QUEUED
    assert len(client.create_calls) == 1

    client.create_release.set()
    first_done = await engine.wait_terminal(first.id)
    second_done = await engine.wait_terminal(second.id)

    assert first_done.status is OperationStatus.SUCCEEDED
    assert second_done.status is OperationStatus.FAILED
    assert second_done.error is not None
    assert second_done.error.code == "sandbox.already_exists"
    assert len(client.create_calls) == 1


async def test_start_already_running_skips_start(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_start("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "start"]
    assert _step(done, "check").status is StepStatus.SUCCEEDED
    start_step = _step(done, "start")
    assert start_step.status is StepStatus.SKIPPED
    assert start_step.detail == {"already": True}
    assert ("start", "demo") not in client.calls


async def test_start_missing_sandbox_fails_not_found(tmp_path: Path) -> None:
    client = StubClient()
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_start("ghost")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sandbox.not_found"
    assert done.error.params == {"name": "ghost"}


async def test_start_stopped_starts_and_verifies(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="stopped")
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_start("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["check", "start", "verify"]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert ("start", "demo") in client.calls
    assert client.infos["demo"].state == "running"


async def test_stop_running_stops_and_verifies(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_stop("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert op.title.code == "op.sandbox.stop"
    assert [step.id for step in done.steps] == ["check", "stop", "verify"]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert ("stop", "demo") in client.calls
    assert client.infos["demo"].state == "stopped"


async def test_stop_already_stopped_skips_stop(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="stopped")
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_stop("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    stop_step = _step(done, "stop")
    assert stop_step.status is StepStatus.SKIPPED
    assert stop_step.detail == {"already": True}
    assert ("stop", "demo") not in client.calls


async def test_restart_stops_starts_and_verifies(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running")
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_restart("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert op.type == "sandbox.stop"
    assert op.title.code == "op.sandbox.restart"
    assert [step.id for step in done.steps] == [
        "check",
        "stop",
        "verify",
        "start",
        "verify-start",
    ]
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert ("stop", "demo") in client.calls
    assert ("start", "demo") in client.calls
    assert client.infos["demo"].state == "running"


async def test_remove_system_sandbox_protected_without_advanced_mode(tmp_path: Path) -> None:
    client = StubClient()
    client.add(SYSTEM_SANDBOX_NAME, state="stopped", agent=SYSTEM_SANDBOX_AGENT)
    service, engine, _ = _service(tmp_path, client, advanced_mode=False)

    op = service.submit_remove(SYSTEM_SANDBOX_NAME, confirm_name=SYSTEM_SANDBOX_NAME)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sandbox.system_protected"
    assert done.error.params == {"name": SYSTEM_SANDBOX_NAME}
    assert ("remove", SYSTEM_SANDBOX_NAME) not in client.calls


async def test_remove_system_sandbox_allowed_in_advanced_mode(tmp_path: Path) -> None:
    client = StubClient()
    client.add("custom-builder", state="stopped", agent=SYSTEM_SANDBOX_AGENT)
    service, engine, _ = _service(tmp_path, client, advanced_mode=True)

    op = service.submit_remove("custom-builder", confirm_name="custom-builder")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert ("remove", "custom-builder") in client.calls
    assert "custom-builder" not in client.infos


async def test_remove_name_mismatch_fails(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="stopped")
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_remove("demo", confirm_name="other")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sandbox.name_mismatch"
    assert done.error.params == {"name": "demo"}
    assert ("remove", "demo") not in client.calls


async def test_remove_check_detail_lists_what_disappears(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="running", workspace="C:/work/demo", additional=1)
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_remove("demo", confirm_name="demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    check_step = _step(done, "check")
    assert check_step.detail == {"running": True, "secrets": "unknown", "workspaces": 2}
    assert [step.id for step in done.steps] == ["check", "remove", "verify"]


async def test_remove_not_removed_fails_verify(tmp_path: Path) -> None:
    client = StubClient()
    client.add("demo", state="stopped")
    client.keep_after_remove = True
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_remove("demo", confirm_name="demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sandbox.not_removed"
    assert done.error.params == {"name": "demo"}


async def test_create_keeps_user_proxy_exceptions(tmp_path: Path) -> None:
    """Свои NO_PROXY/no_proxy не перекрываются, задан один - второй повторяет его."""
    client = StubClient()
    service, engine, _ = _service(tmp_path, client)
    op = service.submit_create("lower", env={"NO_PROXY": "localhost,0.0.0.0"})
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert client.create_calls[0]["env"] == {
        "NO_PROXY": "localhost,0.0.0.0",
        "no_proxy": "localhost,0.0.0.0",
    }

    op = service.submit_create("upper", env={})
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED
    assert client.create_calls[1]["env"] == {
        "NO_PROXY": DEFAULT_NO_PROXY,
        "no_proxy": DEFAULT_NO_PROXY,
    }


async def test_create_busy_host_port_fails_check(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Занятый порт хоста находится до создания: сбой называет порт и держащую песочницу."""
    monkeypatch.setattr(ports, "port_in_use", lambda port, **_: True)
    client = StubClient()
    client.templates = [TemplateImage(repository="docker.io/library/demo", tag="1.0.0")]
    client.add("other", state="running")
    client.ports["other"] = [PortMapping(host_ip="127.0.0.1", host_port=14096, sandbox_port=4096)]
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_create(
        "demo", template="docker.io/library/demo:1.0.0", publish=["127.0.0.1:14096:4096"]
    )
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sandbox.port_busy"
    assert done.error.params == {"port": 14096, "sandbox": "other"}
    assert done.error.hints == ["sandbox.hint.port_busy"]
    assert _step(done, "check").status is StepStatus.FAILED
    assert client.create_calls == []


async def test_create_free_port_proceeds(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ports, "port_in_use", lambda port, **_: False)
    client = StubClient()
    client.templates = [TemplateImage(repository="docker.io/library/demo", tag="1.0.0")]
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_create(
        "demo", template="docker.io/library/demo:1.0.0", publish=["127.0.0.1:14096:4096"]
    )
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert len(client.create_calls) == 1


async def test_create_passes_skills_mode(tmp_path: Path) -> None:
    """Режим доступа к навыкам (FR-SKL-06): выключен, чтение, чтение и запись."""
    client = StubClient()
    service, engine, _ = _service(tmp_path, client)

    op = service.submit_create("demo", template=None, skills="readonly")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert client.create_calls[0]["skills"] == "readonly"
