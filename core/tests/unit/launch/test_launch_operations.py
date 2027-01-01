"""Операция запуска профиля ``profile.launch``: шаги F-01, отмена, секреты (T-2.4).

Проверяет полный набор агента OpenCode (FR-AGT-01), переменные при создании (FR-ENV-04),
импорт тара и предложение сборки без шаблона (FR-PRF-04), режим навыков (FR-SKL-06);
время запуска — замер NFR-PERF-02 в ручной матрице.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import pytest

from sbx_studio.distribution.passport import checksum_path_for, file_sha256, write_checksum
from sbx_studio.launch import operations as launch_ops
from sbx_studio.launch.plan import DEFAULT_NO_PROXY
from sbx_studio.ops.models import LogLevel, OperationStatus, StepStatus
from sbx_studio.platform.credentials import registry_password_key
from sbx_studio.profiles.models import ProfilePort, ProfileWorkspace
from sbx_studio.registry.launches import LaunchRecordStore
from sbx_studio.registry.publications import Publication, PublicationStore
from sbx_studio.registry.resolution import (
    DefaultRegistryReleaseResolver,
    RegistryReleaseState,
)
from sbx_studio.sandboxes import ports as sandbox_ports
from sbx_studio.sandboxes.ports import PortCheck
from sbx_studio.sbx.models import PortMapping
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError
from unit.profiles.fakes import FakeCredentials

from .fakes import (
    FakeRegistryReleases,
    LaunchClient,
    make_library,
    make_profile,
    make_service,
    mock_transport,
    registry_resolution,
    template,
)

EXPECTED_HOSTS = [
    "*.models.dev:443",
    "*.opencode.ai:443",
    "models.dev:443",
    "opencode.ai:443",
]
STEP_IDS = [
    "check",
    "template",
    "sandbox",
    "link",
    "rules",
    "password",
    "server",
    "wait",
    "guard",
    "open",
    "done",
]
MARKER = "MARKER-LAUNCH-SECRET-1234567890"


def _step(operation: Any, step_id: str) -> Any:
    return next(step for step in operation.steps if step.id == step_id)


def _host_setup(tmp_path: Path) -> tuple[Path, Path]:
    work = tmp_path / "work"
    work.mkdir()
    extra = tmp_path / "extra"
    extra.mkdir()
    return work, extra


async def _wait_started(event: threading.Event, timeout: float = 3.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if event.is_set():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("wait probe did not start in time")


async def test_cold_launch_runs_all_steps_in_order(tmp_path: Path) -> None:
    work, extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.mount_targets = {str(work): "/c/work/project"}
    client.grant_all("opencode-sbx", ["models.dev:443"])
    library = make_library(tmp_path)
    opened: list[str] = []
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=library,
        opener=opened.append,
        transport=mock_transport(api=401),
    )
    store.create(
        make_profile(
            name="opencode-sbx",
            primary=work,
            additional=[
                ProfileWorkspace(path=str(extra), target="/home/agent/extra", read_only=True)
            ],
            env={"MY_VAR": "value"},
            ports=[
                ProfilePort(sandbox=4096, host=14196),
                ProfilePort(sandbox=8080, host=18080),
            ],
            cpus=2,
            memory="1g",
            skills="readwrite",
        )
    )

    op = service.submit("demo")
    assert op.type == "profile.launch"
    assert op.queue_class == "sandbox:opencode-sbx"
    assert op.object == "opencode-sbx"
    assert op.title.code == "op.profile.launch"
    assert op.title.params == {"id": "demo", "title": "Profile demo"}
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == STEP_IDS
    assert [step.title.code for step in done.steps] == [
        f"step.launch.{step_id}" for step_id in STEP_IDS
    ]
    statuses = {step.id: step.status for step in done.steps}
    succeeded = (
        "check",
        "sandbox",
        "link",
        "rules",
        "password",
        "server",
        "wait",
        "guard",
        "open",
        "done",
    )
    for step_id in succeeded:
        assert statuses[step_id] is StepStatus.SUCCEEDED, step_id
    assert statuses["template"] is StepStatus.SKIPPED
    assert _step(done, "check").detail == {"template": True, "tar": False}

    assert len(client.create_calls) == 1
    created = client.create_calls[0]
    assert created["name"] == "opencode-sbx"
    assert created["template"] == "docker.io/library/opencode:0.1.0"
    assert created["agent"] == "shell"
    assert created["workspaces"] == [str(work), f"{extra}:/home/agent/extra:ro"]
    assert created["env"] == {
        "MY_VAR": "value",
        "NO_PROXY": DEFAULT_NO_PROXY,
        "no_proxy": DEFAULT_NO_PROXY,
    }
    assert created["cpus"] == 2
    assert created["memory"] == "1g"
    assert created["publish"] == [
        "127.0.0.1:14196:4096",
        "127.0.0.1:18080:8080",
    ]
    assert created["skills"] == "readwrite"
    assert client.link_calls == [("opencode-sbx", "/c/work/project")]
    missing = [host for host in EXPECTED_HOSTS if host != "models.dev:443"]
    assert client.policy_allow_calls == [(missing, "opencode-sbx")]
    assert _step(done, "rules").detail == {"added": 3, "total": 4}
    assert client.password_calls == ["opencode-sbx"]
    assert _step(done, "password").detail == {"source": "memory", "generated": True}
    assert client.wake_calls == ["opencode-sbx"]

    events = client.events
    order = [
        "create_sandbox",
        "link_workspace",
        "policy_allow",
        "set_agent_password",
        "wake_agent",
    ]
    positions = [events.index(name) for name in order]
    assert positions == sorted(positions)
    assert client.publish_calls == []
    assert client.port_set_calls == []
    assert opened == ["http://127.0.0.1:14196"]
    assert _step(done, "wait").detail["seconds"] >= 0
    assert _step(done, "guard").detail == {
        "protected": True,
        "passwordSet": True,
        "passwordVerified": True,
    }
    assert _step(done, "open").status is StepStatus.SUCCEEDED
    assert _step(done, "done").detail == {
        "address": "http://127.0.0.1:14196",
        "sandbox": "opencode-sbx",
        "protected": True,
    }


async def test_warm_launch_reuses_running_sandbox_and_opens_client(tmp_path: Path) -> None:
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
        ports=[PortMapping(host_ip="127.0.0.1", host_port=4096, sandbox_port=4096)],
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    opened: list[str] = []
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        opener=opened.append,
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert client.create_calls == []
    assert client.start_calls == []
    assert client.password_calls == []
    assert client.publish_calls == []
    assert client.policy_allow_calls == []
    sandbox_step = _step(done, "sandbox")
    assert sandbox_step.status is StepStatus.SKIPPED
    assert sandbox_step.detail == {"existing": True, "state": "running"}
    assert _step(done, "password").status is StepStatus.SKIPPED
    # Работающей песочнице сервер не перенастраивают, но вызов оболочки идёт:
    # хук образа поднимает сервер, если его нет.
    server_step = _step(done, "server")
    assert server_step.status is StepStatus.SUCCEEDED
    assert server_step.detail == {"port": 4096}
    assert client.wake_calls == ["opencode-sbx"]
    rules_step = _step(done, "rules")
    assert rules_step.status is StepStatus.SKIPPED
    assert rules_step.detail == {"added": 0, "total": 4}
    assert opened == ["http://127.0.0.1:4096"]
    assert _step(done, "guard").detail == {
        "protected": True,
        "passwordSet": None,
        "passwordVerified": None,
    }
    assert _step(done, "done").detail == {
        "address": "http://127.0.0.1:4096",
        "sandbox": "opencode-sbx",
        "protected": True,
    }


async def test_stopped_sandbox_is_started_with_password_and_wake(tmp_path: Path) -> None:
    """После остановки песочницы сервера в ней нет: пароль задаётся заново, сервер поднимается."""
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="stopped",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
        ports=[PortMapping(host_ip="127.0.0.1", host_port=4096, sandbox_port=4096)],
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert client.start_calls == ["opencode-sbx"]
    assert client.create_calls == []
    assert client.password_calls == ["opencode-sbx"]
    assert client.wake_calls == ["opencode-sbx"]
    assert client.publish_calls == []
    assert client.infos["opencode-sbx"].state == "running"
    assert _step(done, "sandbox").status is StepStatus.SUCCEEDED
    assert _step(done, "password").status is StepStatus.SUCCEEDED
    server_step = _step(done, "server")
    assert server_step.status is StepStatus.SUCCEEDED
    assert server_step.detail == {"port": 4096}
    assert _step(done, "guard").detail == {
        "protected": True,
        "passwordSet": True,
        "passwordVerified": True,
    }
    assert _step(done, "done").detail["address"] == "http://127.0.0.1:4096"
    # Пароль - до вызова оболочки, поднимающего сервер.
    assert client.events.index("set_agent_password") < client.events.index("wake_agent")


async def test_profile_port_is_set_before_server_start(tmp_path: Path) -> None:
    """Порт из профиля, отличный от порта образа, задаётся серверу до первого запуска."""
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.mount_targets = {str(work): "/c/work/project"}
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=401),
    )
    store.create(
        make_profile(
            name="opencode-sbx",
            primary=work,
            ports=[ProfilePort(sandbox=5000, host=15000)],
            server_port=5000,
        )
    )

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert client.create_calls[0]["publish"] == ["127.0.0.1:15000:5000"]
    assert client.port_set_calls == [("opencode-sbx", 5000)]
    assert client.publish_calls == []
    order = ["set_agent_password", "set_agent_server_port", "wake_agent"]
    positions = [client.events.index(name) for name in order]
    assert positions == sorted(positions)
    assert _step(done, "server").detail == {"port": 5000}
    assert _step(done, "done").detail["address"] == "http://127.0.0.1:15000"


async def test_server_port_is_published_when_missing(tmp_path: Path) -> None:
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert client.publish_calls == [("opencode-sbx", "127.0.0.1:4096:4096")]


async def test_running_sandbox_with_other_server_port_fails_fast(tmp_path: Path) -> None:
    """Работающей песочнице порт не сменить: сбой с пояснением, а не минута ожидания."""
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
        ports=[PortMapping(host_ip="127.0.0.1", host_port=4096, sandbox_port=4096)],
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=401),
    )
    store.create(
        make_profile(
            name="opencode-sbx",
            primary=work,
            ports=[ProfilePort(sandbox=5000, host=15000)],
            server_port=5000,
        )
    )

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.server_port_mismatch"
    assert done.error.params == {"port": 5000, "current": "4096"}
    assert done.error.hints == ["launch.hint.restart_sandbox"]
    assert _step(done, "server").status is StepStatus.FAILED
    assert client.port_set_calls == []
    assert client.wake_calls == []
    assert all(step.id not in ("wait", "open", "done") for step in done.steps)


async def test_shell_agent_with_custom_port_fails_at_check(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [template(repository="docker.io/library/plain", tag="1.0.0")]
    library = make_library(tmp_path)
    image_path = library.current().resolve_path("images/plain.yaml")
    image_path.parent.mkdir(parents=True, exist_ok=True)
    image_path.write_text(
        'schema: 1\ntitle: Plain\nversion: "1.0.0"\nagent:\n  kind: shell\n',
        encoding="utf-8",
    )
    service, engine, _profiles, store = make_service(
        tmp_path, client, library=library, transport=mock_transport()
    )
    store.create(make_profile(image="plain", name="plain-sbx", primary=None, server_port=5000))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.server_port_unsupported"
    assert done.error.params == {"kind": "shell", "port": 5000}
    assert _step(done, "check").status is StepStatus.FAILED
    assert client.create_calls == []


async def test_missing_template_with_tar_is_imported_inside_operation(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = []
    client.load_adds_template = template()
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    library = make_library(tmp_path)
    dist_dir = library.current().root / ".studio" / "dist"
    dist_dir.mkdir(parents=True)
    tar_path = dist_dir / "opencode-0.1.0.tar"
    tar_path.write_bytes(b"tar-payload")
    write_checksum(checksum_path_for(tar_path), file_sha256(tar_path), tar_path.name)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=library,
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=None))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "check").detail == {"template": False, "tar": True}
    assert _step(done, "template").status is StepStatus.SUCCEEDED
    assert client.template_load_calls == [str(tar_path)]
    assert client.create_calls
    log = engine.logs.read_text(op.id)
    assert "matches" in log
    assert "Loaded template" in log


@pytest.mark.parametrize(
    ("build_if_missing", "expected_hints"),
    [(True, ["launch.hint.build"]), (False, [])],
)
async def test_missing_template_and_tar_fails_with_optional_build_hint(
    tmp_path: Path, build_if_missing: bool, expected_hints: list[str]
) -> None:
    client = LaunchClient()
    client.templates = []
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(),
    )
    store.create(
        make_profile(
            name="opencode-sbx",
            primary=None,
            build_if_missing=build_if_missing,
        )
    )

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.template_missing"
    assert done.error.params == {
        "image": "opencode",
        "version": "0.1.0",
        "reference": "docker.io/library/opencode:0.1.0",
    }
    assert done.error.hints == expected_hints
    assert _step(done, "check").status is StepStatus.FAILED
    assert _step(done, "check").detail == {"template": False, "tar": False}
    assert client.create_calls == []


async def test_rules_already_granted_skip_rules_step(tmp_path: Path) -> None:
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    rules_step = _step(done, "rules")
    assert rules_step.status is StepStatus.SKIPPED
    assert rules_step.detail == {"added": 0, "total": 4}
    assert client.policy_allow_calls == []


async def test_rules_incomplete_fails_after_verify(tmp_path: Path) -> None:
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.policy_applies = False
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
    )
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.rules_incomplete"
    assert done.error.params == {"missing": 4}
    rules_step = _step(done, "rules")
    assert rules_step.status is StepStatus.FAILED
    assert rules_step.detail == {"added": 4, "total": 4}
    assert all(step.id not in ("wait", "open", "done") for step in done.steps)


async def test_wait_timeout_reports_server_not_ready_with_hint(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    work, _extra = _host_setup(tmp_path)
    monkeypatch.setattr(launch_ops, "WAIT_TIMEOUT_S", 0.06)
    monkeypatch.setattr(launch_ops, "WAIT_STEP_S", 0.01)
    monkeypatch.setattr(launch_ops, "WAIT_LOG_EVERY_S", 0.01)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(fail_root=True),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.server_not_ready"
    assert done.error.params == {"address": "http://127.0.0.1:4096"}
    assert done.error.hints == ["launch.hint.service_status"]
    assert _step(done, "wait").status is StepStatus.FAILED
    assert all(step.id not in ("guard", "open") for step in done.steps)
    log = engine.logs.read_text(op.id)
    assert "waiting for server" in log
    assert "did not respond" in log
    assert done.progress is not None
    assert done.progress.total == 240
    assert done.progress.unit == "tick"
    assert done.progress.done is not None and done.progress.done >= 1


async def test_unprotected_server_warns_and_marks_guard_false(tmp_path: Path) -> None:
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(root=200, api=200),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    guard_step = _step(done, "guard")
    assert guard_step.status is StepStatus.SUCCEEDED
    assert guard_step.detail == {
        "protected": False,
        "passwordSet": None,
        "passwordVerified": None,
    }
    done_step = _step(done, "done")
    assert done_step.detail["protected"] is False
    log = engine.logs.read_text(op.id)
    assert "server API answers without a password" in log
    assert "warning" in log.lower()


async def test_guard_accepts_rejection_with_403(tmp_path: Path) -> None:
    """Защищён и тот сервер, что отклоняет запрос без пароля кодом 403."""
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
        ports=[PortMapping(host_ip="127.0.0.1", host_port=4096, sandbox_port=4096)],
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=403),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "guard").detail == {
        "protected": True,
        "passwordSet": None,
        "passwordVerified": None,
    }


async def test_locally_denied_host_is_not_granted(tmp_path: Path) -> None:
    """Локальный запрет песочницы запуск не отменяет: хост остаётся запрещённым."""
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.mount_targets = {str(work): "/c/work/project"}
    client.deny("opencode-sbx", ["opencode.ai:443"])
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    granted = [host for host in EXPECTED_HOSTS if host != "opencode.ai:443"]
    assert client.policy_allow_calls == [(granted, "opencode-sbx")]
    rules_step = _step(done, "rules")
    assert rules_step.status is StepStatus.SUCCEEDED
    assert rules_step.detail == {"added": 3, "total": 4}
    log = engine.logs.read_text(op.id)
    assert "host opencode.ai:443 stays denied by a local rule" in log


async def test_global_allow_counts_as_granted(tmp_path: Path) -> None:
    """Глобальное allow сети покрывает хосты образа: правила песочнице не нужны."""
    client = LaunchClient()
    client.templates = [template()]
    client.allow_globally(["**"])
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=None))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert client.policy_allow_calls == []
    rules_step = _step(done, "rules")
    assert rules_step.status is StepStatus.SKIPPED
    assert rules_step.detail == {"added": 0, "total": 4}


async def test_mode_none_skips_server_steps_and_returns_null_address(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [template()]
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)

    def unexpected_http(request: Any) -> Any:
        raise AssertionError(f"no HTTP call expected in mode none: {request.url}")

    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=httpx.MockTransport(unexpected_http),
    )
    store.create(make_profile(name="opencode-sbx", primary=None, mode="none"))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    for step_id in ("password", "server", "wait", "guard", "open"):
        assert _step(done, step_id).status is StepStatus.SKIPPED, step_id
    assert client.create_calls and client.create_calls[0]["name"] == "opencode-sbx"
    assert client.password_calls == []
    assert client.wake_calls == []
    assert _step(done, "done").detail == {
        "address": None,
        "sandbox": "opencode-sbx",
        "protected": False,
    }


async def test_open_client_none_skips_open_step(tmp_path: Path) -> None:
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    opened: list[str] = []
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        opener=opened.append,
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=work, open_client="none"))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    open_step = _step(done, "open")
    assert open_step.status is StepStatus.SKIPPED
    assert open_step.detail == {"client": "none"}
    assert opened == []
    assert _step(done, "done").detail["address"] == "http://127.0.0.1:4096"


async def test_cancel_after_running_warm_launch_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Работающая песочница — точка невозврата: отмена после неё не принимается (10.6.6)."""
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    started = threading.Event()
    release = asyncio.Event()

    async def slow_check(host_port: int, **kwargs: Any) -> PortCheck:
        del host_port, kwargs
        started.set()
        await release.wait()
        return PortCheck(reachable=True, status_code=401)

    monkeypatch.setattr(sandbox_ports, "check_port", slow_check)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    await _wait_started(started)
    assert op.cancellable is False
    assert engine.cancel(op.id) is None
    release.set()
    done = await engine.wait_terminal(op.id, timeout=5.0)

    assert done.status is OperationStatus.SUCCEEDED
    assert done.cancellable is False
    log = engine.logs.read_text(op.id)
    assert "sandbox opencode-sbx is running; launch continues without cancellation" in log


async def test_cancel_after_running_cold_launch_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Новая песочница после подтверждения running не отменяется, запуск доходит до конца."""
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.mount_targets = {str(work): "/c/work/project"}
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    started = threading.Event()
    release = asyncio.Event()

    async def slow_check(host_port: int, **kwargs: Any) -> PortCheck:
        del host_port, kwargs
        started.set()
        await release.wait()
        return PortCheck(reachable=True, status_code=401)

    monkeypatch.setattr(sandbox_ports, "check_port", slow_check)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    await _wait_started(started)
    assert op.cancellable is False
    assert engine.cancel(op.id) is None
    release.set()
    done = await engine.wait_terminal(op.id, timeout=5.0)

    assert done.status is OperationStatus.SUCCEEDED
    assert done.cancellable is False
    assert client.remove_calls == []
    assert client.create_calls and client.create_calls[0]["name"] == "opencode-sbx"


async def test_cancel_during_create_removes_created_sandbox(tmp_path: Path) -> None:
    """Отмена во время create_sandbox убирает созданную этой операцией песочницу."""
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.block_create = True
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    await _wait_started(client.create_started)
    assert engine.cancel(op.id) is not None
    done = await engine.wait_terminal(op.id, timeout=5.0)

    assert done.status is OperationStatus.INTERRUPTED
    assert client.remove_calls == ["opencode-sbx"]
    log = engine.logs.read_text(op.id)
    assert "removing sandbox opencode-sbx left by the interrupted launch" in log


async def test_cancel_during_existing_sandbox_start_keeps_sandbox(tmp_path: Path) -> None:
    """Стартовавшая существующая песочница при отмене не удаляется."""
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="stopped",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
        ports=[PortMapping(host_ip="127.0.0.1", host_port=4096, sandbox_port=4096)],
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    client.block_start = True
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    await _wait_started(client.start_started)
    assert engine.cancel(op.id) is not None
    done = await engine.wait_terminal(op.id, timeout=5.0)

    assert done.status is OperationStatus.INTERRUPTED
    assert client.start_calls == ["opencode-sbx"]
    assert client.remove_calls == []


async def test_not_running_created_sandbox_is_removed(tmp_path: Path) -> None:
    """Песочница, не вышедшая в running, убирается, исход операции сохраняется."""
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.create_state = "stopped"
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.sandbox_not_running"
    assert client.remove_calls == ["opencode-sbx"]
    log = engine.logs.read_text(op.id)
    assert "removing sandbox opencode-sbx left by the interrupted launch" in log


async def test_failed_removal_is_logged_without_replacing_outcome(tmp_path: Path) -> None:
    """Сбой удаления песочницы пишется в журнал ERROR и не подменяет ошибку операции."""
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.create_state = "stopped"
    client.remove_error = SbxError(
        "sbx.command_failed",
        {"args": ["rm", "--force", "opencode-sbx"], "exitCode": 1},
        "remove failed",
        exit_code=1,
    )
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.sandbox_not_running"
    assert client.remove_calls == ["opencode-sbx"]
    page = engine.logs.read(op.id)
    removal_errors = [
        line for line in page.lines if "sandbox opencode-sbx was not removed" in line.text
    ]
    assert removal_errors and removal_errors[0].level is LogLevel.ERROR


async def test_password_marker_absent_from_log_history_and_fake_arguments(
    tmp_path: Path,
) -> None:
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.echo_password = True
    client.mount_targets = {str(work): "/c/work/project"}
    service, engine, profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        opener=lambda _url: True,
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))
    profiles.replace_password("demo", MARKER)

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert client.password_hash == hashlib.sha256(MARKER.encode("utf-8")).hexdigest()
    assert client.password_calls == ["opencode-sbx"]
    log = engine.logs.read_text(op.id)
    assert MARKER not in log
    assert "***" in log
    history_files = [path for path in (tmp_path / "ops").rglob("*") if path.is_file()]
    assert history_files
    for path in history_files:
        assert MARKER not in path.read_text(encoding="utf-8", errors="replace")
    assert MARKER not in done.model_dump_json(by_alias=True)
    assert MARKER not in repr(client.calls)
    assert MARKER not in repr(client.password_calls)
    assert engine.scrubber.contains_registered(MARKER) is False


async def test_submit_missing_profile_and_without_client(tmp_path: Path) -> None:
    client = LaunchClient()
    service, _engine, _profiles, _store = make_service(
        tmp_path, client, library=make_library(tmp_path)
    )
    with pytest.raises(CodeError) as missing:
        service.submit("ghost")
    assert missing.value.body.code == "profile.not_found"
    assert missing.value.body.params == {"id": "ghost"}

    second = tmp_path / "second"
    second.mkdir()
    service2, _engine2, _profiles2, store2 = make_service(
        second, None, library=make_library(second)
    )
    store2.create(make_profile("demo", primary=None))
    with pytest.raises(CodeError) as no_sbx:
        service2.submit("demo")
    assert no_sbx.value.body.code == "system.no_sbx"


async def test_check_invalid_name_missing_folder_and_missing_image(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [template()]
    service, engine, _profiles, store = make_service(
        tmp_path, client, library=make_library(tmp_path)
    )
    store.create(make_profile("badname", name="bad_name", primary=None))
    op = service.submit("badname")
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sandbox.name_invalid"
    assert done.error.params == {"name": "bad_name", "reason": "characters"}
    assert _step(done, "check").status is StepStatus.FAILED
    assert client.create_calls == []

    missing_folder = tmp_path / "no-such-folder"
    store.create(make_profile("nofolder", name="opencode-sbx", primary=missing_folder))
    op2 = service.submit("nofolder")
    done2 = await engine.wait_terminal(op2.id)
    assert done2.error is not None
    assert done2.error.code == "launch.folder_not_found"
    assert done2.error.params == {"path": str(missing_folder)}

    store.create(make_profile("noimage", image="ghost", name="opencode-sbx", primary=None))
    op3 = service.submit("noimage")
    done3 = await engine.wait_terminal(op3.id)
    assert done3.error is not None
    assert done3.error.code == "render.image_not_found"
    assert done3.error.params == {"name": "ghost"}
    assert _step(done3, "check").status is StepStatus.FAILED


async def test_busy_host_port_fails_check_with_owner(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Порт хоста занят другой песочницей: сбой на проверке, с именем мешающей."""
    monkeypatch.setattr(sandbox_ports, "port_in_use", lambda port, **_: port == 15000)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "other",
        state="running",
        ports=[PortMapping(host_ip="127.0.0.1", host_port=15000, sandbox_port=4096)],
    )
    service, engine, _profiles, store = make_service(
        tmp_path, client, library=make_library(tmp_path), transport=mock_transport()
    )
    store.create(
        make_profile(
            name="opencode-sbx", primary=None, ports=[ProfilePort(sandbox=4096, host=15000)]
        )
    )

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.port_busy"
    assert done.error.params == {"port": 15000, "sandbox": "other"}
    assert done.error.hints == ["launch.hint.port_busy"]
    assert _step(done, "check").status is StepStatus.FAILED
    assert _step(done, "check").detail == {"port": 15000}
    assert client.create_calls == []


async def test_own_running_sandbox_port_is_not_reported_busy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Своя работающая песочница держит свой порт — это не конфликт."""
    monkeypatch.setattr(sandbox_ports, "port_in_use", lambda port, **_: True)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="running",
        ports=[PortMapping(host_ip="127.0.0.1", host_port=4096, sandbox_port=4096)],
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    service, engine, _profiles, store = make_service(
        tmp_path, client, library=make_library(tmp_path), transport=mock_transport(api=401)
    )
    store.create(make_profile(name="opencode-sbx", primary=None))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert client.create_calls == []


def _write_provider(
    library: Any,
    name: str = "corp",
    *,
    env: str = "CORP_API_KEY",
    groups: tuple[str, ...] = (),
) -> None:
    """Провайдер библиотеки для проверок запуска профиля."""
    lines = [
        "schema: 1",
        "title: Corp Provider",
        "endpoint: https://corp.example.test/v1",
        "auth:",
        "  secret:",
        "    host: corp.example.test",
        f"    env: {env}",
    ]
    if groups:
        lines += ["network:", "  groups:", *(f"    - {group}" for group in groups)]
    lines += ["models:", "  - id: corp-model-1", "defaultModel: corp-model-1"]
    path = library.current().root / "providers" / f"{name}.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _write_image(
    library: Any,
    name: str,
    *,
    provider: str | None,
    agent: str = "opencode",
    version: str = "1.0.0",
) -> None:
    lines = [
        "schema: 1",
        f"title: {name}",
        f'version: "{version}"',
        "agent:",
        f"  kind: {agent}",
    ]
    if provider:
        lines.append(f"provider: {provider}")
    path = library.current().root / "images" / f"{name}.yaml"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


async def test_guard_calls_api_config_and_verifies_profile_password(tmp_path: Path) -> None:
    """Защита проверяется по /api/config; пароль профиля уходит Basic opencode:."""
    client = LaunchClient()
    client.templates = [template()]
    requests: list[tuple[str, str | None]] = []
    expected_auth = "Basic " + base64.b64encode(f"opencode:{MARKER}".encode()).decode("ascii")

    def handler(request: httpx.Request) -> httpx.Response:
        auth = request.headers.get("authorization")
        requests.append((request.url.path, auth))
        if request.url.path == "/api/config":
            if auth is None:
                return httpx.Response(401)
            return httpx.Response(200 if auth == expected_auth else 401)
        return httpx.Response(200)

    service, engine, profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=httpx.MockTransport(handler),
    )
    store.create(make_profile(name="opencode-sbx", primary=None))
    profiles.replace_password("demo", MARKER)

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "guard").detail == {
        "protected": True,
        "passwordSet": True,
        "passwordVerified": True,
    }
    api_requests = [(path, auth) for path, auth in requests if path == "/api/config"]
    assert [path for path, _auth in api_requests] == ["/api/config", "/api/config"]
    assert api_requests[0][1] is None
    assert api_requests[1][1] == expected_auth
    assert MARKER not in engine.logs.read_text(op.id)
    assert MARKER not in done.model_dump_json(by_alias=True)
    for path in (tmp_path / "ops").rglob("*"):
        if path.is_file():
            assert MARKER not in path.read_text(encoding="utf-8", errors="replace")


async def test_guard_password_mismatch_warns_with_hint(tmp_path: Path) -> None:
    """401 на пароль профиля - предупреждение с подсказкой, не сбой запуска."""
    client = LaunchClient()
    client.templates = [template()]
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    service, engine, profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(api=401, accept_any_basic=False),
    )
    store.create(make_profile(name="opencode-sbx", primary=None))
    profiles.replace_password("demo", MARKER)

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "guard").detail == {
        "protected": True,
        "passwordSet": True,
        "passwordVerified": False,
    }
    log = engine.logs.read_text(op.id)
    assert "server rejected the profile password (HTTP 401)" in log
    assert "launch.hint.password_mismatch" in log
    assert "warning" in log.lower()
    assert MARKER not in log


async def test_provider_key_missing_in_secrets_fails_check_with_add_key_hint(
    tmp_path: Path,
) -> None:
    client = LaunchClient()
    client.templates = [template()]
    library = make_library(tmp_path)
    _write_provider(library)
    service, engine, _profiles, store = make_service(
        tmp_path, client, library=library, transport=mock_transport()
    )
    store.create(make_profile(name="opencode-sbx", primary=None, provider="corp"))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "provider.key_missing"
    assert done.error.params == {"provider": "corp", "env": "CORP_API_KEY"}
    assert done.error.hints == ["provider.hint.add_key"]
    assert _step(done, "check").status is StepStatus.FAILED
    assert client.create_calls == []
    assert client.list_secrets_calls == [None]


async def test_provider_key_missing_in_existing_sandbox_requires_recreate(
    tmp_path: Path,
) -> None:
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox("opencode-sbx", state="running")
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    client.secret_envs = {"CORP_API_KEY"}
    library = make_library(tmp_path)
    _write_provider(library)
    service, engine, _profiles, store = make_service(
        tmp_path, client, library=library, transport=mock_transport()
    )
    store.create(make_profile(name="opencode-sbx", primary=None, provider="corp"))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "provider.key_missing"
    assert done.error.params == {"provider": "corp", "env": "CORP_API_KEY"}
    assert done.error.hints == ["provider.hint.recreate_sandbox"]
    assert _step(done, "check").status is StepStatus.FAILED
    assert _step(done, "check").detail == {"recreate": True}
    assert client.env_check_calls == [("opencode-sbx", "CORP_API_KEY")]
    assert client.create_calls == []
    assert client.wake_calls == []


async def test_profile_provider_config_is_written_before_wake(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [template()]
    client.secret_envs = {"CORP_API_KEY"}
    client.sandbox_env_vars = {"opencode-sbx": {"CORP_API_KEY"}}
    library = make_library(tmp_path)
    _write_provider(library)
    service, engine, _profiles, store = make_service(
        tmp_path, client, library=library, transport=mock_transport()
    )
    store.create(make_profile(name="opencode-sbx", primary=None, provider="corp"))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == STEP_IDS
    assert len(client.config_writes) == 1
    sandbox, content = client.config_writes[0]
    assert sandbox == "opencode-sbx"
    data = json.loads(content.decode("utf-8"))
    assert data["provider"]["corp"]["options"]["apiKey"] == "{env:CORP_API_KEY}"
    assert data["model"] == "corp-model-1"
    assert client.events.index("write_agent_config") < client.events.index("wake_agent")
    log = engine.logs.read_text(op.id)
    assert "agent provider set to corp" in log
    assert _step(done, "server").status is StepStatus.SUCCEEDED
    assert _step(done, "guard").detail["passwordVerified"] is True


async def test_profile_provider_equal_to_image_provider_is_not_rewritten(
    tmp_path: Path,
) -> None:
    client = LaunchClient()
    client.templates = [template(repository="docker.io/library/corpimg", tag="1.0.0")]
    client.secret_envs = {"CORP_API_KEY"}
    library = make_library(tmp_path)
    _write_provider(library)
    _write_image(library, "corpimg", provider="corp")
    service, engine, _profiles, store = make_service(
        tmp_path, client, library=library, transport=mock_transport()
    )
    store.create(
        make_profile(
            image="corpimg",
            name="corpimg-sbx",
            primary=None,
            provider="corp",
        )
    )

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert client.config_writes == []
    log = engine.logs.read_text(op.id)
    assert "agent provider set to corp" not in log


async def test_provider_key_check_of_stopped_sandbox_happens_after_start(
    tmp_path: Path,
) -> None:
    """Остановленную песочницу проверка переменной не будит: смотрим после запуска."""
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox("opencode-sbx", state="stopped")
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    client.secret_envs = {"CORP_API_KEY"}
    library = make_library(tmp_path)
    _write_provider(library)
    service, engine, _profiles, store = make_service(
        tmp_path, client, library=library, transport=mock_transport()
    )
    store.create(make_profile(name="opencode-sbx", primary=None, provider="corp"))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "provider.key_missing"
    assert done.error.hints == ["provider.hint.recreate_sandbox"]
    assert _step(done, "check").status is StepStatus.SUCCEEDED
    assert _step(done, "server").status is StepStatus.FAILED
    assert client.start_calls == ["opencode-sbx"]
    assert client.events.index("start_sandbox") < client.events.index("sandbox_has_env")
    assert client.wake_calls == []


async def test_registry_release_launches_with_registry_template_and_pull_always(
    tmp_path: Path,
) -> None:
    client = LaunchClient()
    client.templates = []
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    resolver = FakeRegistryReleases(registry_resolution())
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        transport=mock_transport(api=401),
        registry_releases=resolver,
    )
    store.create(make_profile(name="opencode-sbx", primary=None))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == STEP_IDS
    assert _step(done, "check").detail == {"template": False, "tar": False}
    template_step = _step(done, "template")
    assert template_step.title.code == "step.launch.template_registry"
    assert template_step.title.params == {"reference": "opencode:0.1.0", "store": "Corp Nexus"}
    assert template_step.status is StepStatus.SUCCEEDED
    assert template_step.detail == {
        "templateSource": "registry",
        "store": "corp",
        "storeTitle": "Corp Nexus",
        "reference": "nexus.corp.local:8443/sbx/opencode:0.1.0",
        "digest": "sha256:abc",
        "cache": False,
        "registryAvailable": True,
    }
    assert resolver.calls == [(service.library.current().id, "opencode", "0.1.0")]
    assert len(client.create_calls) == 1
    created = client.create_calls[0]
    assert created["template"] == "nexus.corp.local:8443/sbx/opencode:0.1.0"
    assert created["template_pull"] == "always"
    assert _step(done, "done").detail == {
        "address": "http://127.0.0.1:4096",
        "sandbox": "opencode-sbx",
        "protected": True,
        "templateSource": "registry",
        "store": "corp",
        "cache": False,
        "registryAvailable": True,
    }
    log = engine.logs.read_text(op.id)
    assert "checking connected OCI stores" in log
    assert "pulling template opencode:0.1.0 from store corp" in log
    assert "creating sandbox opencode-sbx from registry template" in log


async def test_registry_release_digest_mismatch_fails_check(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = []
    resolver = FakeRegistryReleases(
        registry_resolution(
            RegistryReleaseState.MISMATCH,
            expected_digest="sha256:old",
            actual_digest="sha256:new",
            digest="sha256:new",
        )
    )
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        transport=mock_transport(),
        registry_releases=resolver,
    )
    store.create(make_profile(name="opencode-sbx", primary=None))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.release_changed"
    assert done.error.params == {
        "image": "opencode",
        "version": "0.1.0",
        "store": "corp",
        "expected": "sha256:old",
        "actual": "sha256:new",
    }
    assert done.error.hints == ["launch.hint.release_changed"]
    assert _step(done, "check").status is StepStatus.FAILED
    assert client.create_calls == []
    log = engine.logs.read_text(op.id)
    assert "changed" in log
    assert "sha256:old" in log


async def test_registry_unreachable_runs_from_cache_and_marks_launch(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = []
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    resolver = FakeRegistryReleases(
        registry_resolution(
            RegistryReleaseState.CACHE,
            actual_digest=None,
            reason="store.unreachable",
        )
    )
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        transport=mock_transport(api=401),
        registry_releases=resolver,
    )
    store.create(make_profile(name="opencode-sbx", primary=None))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    template_step = _step(done, "template")
    assert template_step.title.code == "step.launch.template_registry"
    assert template_step.detail == {
        "templateSource": "registry",
        "store": "corp",
        "storeTitle": "Corp Nexus",
        "reference": "nexus.corp.local:8443/sbx/opencode:0.1.0",
        "digest": "sha256:abc",
        "cache": True,
        "registryAvailable": False,
        "reason": "store.unreachable",
    }
    assert client.create_calls[0]["template"] == "nexus.corp.local:8443/sbx/opencode:0.1.0"
    assert client.create_calls[0]["template_pull"] == "always"
    done_detail = _step(done, "done").detail
    assert done_detail["templateSource"] == "registry"
    assert done_detail["cache"] is True
    assert done_detail["registryAvailable"] is False
    log = engine.logs.read_text(op.id)
    assert "registry store corp is unavailable (store.unreachable)" in log
    assert "using cached template if present" in log


async def test_docker_login_expired_fails_with_login_required(tmp_path: Path) -> None:
    """Истёкший вход в Docker — код login.required, а не общий сбой команды (FR-GEN-15)."""
    client = LaunchClient()
    client.templates = [template()]

    def deny(*, on_output: Any = None) -> list[Any]:
        del on_output
        raise SbxError(
            "sbx.command_failed",
            {"args": ["template", "ls", "--json"], "exitCode": 1},
            "template ls: sbx exited with code 1",
            raw="error: not signed in to Docker\n",
            exit_code=1,
        )

    client.list_all_templates = deny  # type: ignore[method-assign]
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        transport=mock_transport(),
    )
    store.create(make_profile(name="opencode-sbx", primary=None))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "login.required"
    assert [detail.code for detail in done.error.details] == ["cli.docker_login_expired.cause"]
    assert "cli.docker_login_expired.action" in done.error.hints
    assert _step(done, "check").status is StepStatus.FAILED


async def test_registry_create_login_expired_keeps_login_required(tmp_path: Path) -> None:
    """Отказ «not signed in to Docker» при создании из реестра не маскируется сбоем реестра."""
    client = LaunchClient()
    client.templates = []
    client.create_error = SbxError(
        "sbx.command_failed",
        {"args": ["create"], "exitCode": 1},
        "create sandbox: sbx exited with code 1",
        raw="error: not signed in to Docker\n",
        exit_code=1,
    )
    resolver = FakeRegistryReleases(registry_resolution(RegistryReleaseState.READY))
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        transport=mock_transport(),
        registry_releases=resolver,
    )
    store.create(make_profile(name="opencode-sbx", primary=None))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "login.required"
    assert _step(done, "sandbox").status is StepStatus.FAILED


async def test_registry_pull_failure_wraps_cli_error(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = []
    client.create_error = SbxError(
        "sbx.command_failed",
        {"args": ["create"], "exitCode": 1},
        "create sandbox: sbx exited with code 1",
        raw='error: pull failed for image "nexus.corp.local:8443/sbx/opencode:0.1.0"\n',
        exit_code=1,
    )
    resolver = FakeRegistryReleases(
        registry_resolution(
            RegistryReleaseState.CACHE,
            actual_digest=None,
            reason="store.unreachable",
        )
    )
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        transport=mock_transport(),
        registry_releases=resolver,
    )
    store.create(make_profile(name="opencode-sbx", primary=None))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.registry_unavailable"
    assert done.error.params == {"image": "opencode", "version": "0.1.0", "store": "corp"}
    assert done.error.hints[0] == "launch.hint.check_registry"
    assert "cli.registry_pull_failed.action" in done.error.hints
    assert any(issue.code == "cli.registry_pull_failed.cause" for issue in done.error.details)
    sandbox_step = _step(done, "sandbox")
    assert sandbox_step.status is StepStatus.FAILED
    assert sandbox_step.detail["templateSource"] == "registry"
    assert _step(done, "template").status is StepStatus.SUCCEEDED


async def test_registry_resolver_returning_none_keeps_template_missing(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = []
    resolver = FakeRegistryReleases(None)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        transport=mock_transport(),
        registry_releases=resolver,
    )
    store.create(make_profile(name="opencode-sbx", primary=None))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.template_missing"
    assert done.error.params == {
        "image": "opencode",
        "version": "0.1.0",
        "reference": "docker.io/library/opencode:0.1.0",
    }
    assert _step(done, "check").detail == {"template": False, "tar": False}
    assert resolver.calls == [(service.library.current().id, "opencode", "0.1.0")]
    assert client.create_calls == []
    log = engine.logs.read_text(op.id)
    assert "no registry release opencode:0.1.0 found" in log


class _DigestClient:
    """Клиент хранилища для проверки разрешения: digest и закрытие."""

    def __init__(self, digest: str = "sha256:abc") -> None:
        self.digest = digest
        self.closed = False

    async def get_manifest_digest(
        self, image: str, version: str, *, namespace: str | None = None
    ) -> str | None:
        del image, version, namespace
        return self.digest

    async def aclose(self) -> None:
        self.closed = True


class _ClientFactory:
    def __init__(self) -> None:
        self.passwords: list[str | None] = []

    def __call__(self, store: Any, password: str | None, ca_file: Any) -> _DigestClient:
        del store, ca_file
        self.passwords.append(password)
        return _DigestClient()


async def test_registry_password_marker_never_leaks(tmp_path: Path) -> None:
    work_marker = MARKER
    client = LaunchClient()
    client.templates = []
    library = make_library(tmp_path)
    bound = library.current()
    bound.write_document(
        "store",
        "corp",
        {
            "schema": 1,
            "title": "Corp Nexus",
            "kind": "oci",
            "endpoint": "nexus.corp.local:8443",
            "namespace": "sbx",
            "auth": {"method": "credentials", "username": "deploy"},
        },
        None,
    )
    data_dir = tmp_path / "data"
    publications = PublicationStore(data_dir)
    publications.record(
        Publication(
            library=bound.id,
            store="corp",
            image="opencode",
            version="0.1.0",
            title="OpenCode",
            reference="nexus.corp.local:8443/sbx/opencode:0.1.0",
            digest="sha256:abc",
            size=1,
            published_at=utcnow(),
            source_hash="source",
        )
    )
    credentials = FakeCredentials()
    credentials.data[registry_password_key("corp")] = work_marker
    factory = _ClientFactory()
    resolver = DefaultRegistryReleaseResolver(
        publications=publications,
        launches=LaunchRecordStore(data_dir),
        credentials=credentials.as_store(),
        client_factory=factory,
    )
    raw = (
        f'error: pull failed for image "nexus.corp.local:8443/sbx/opencode:0.1.0"\n{work_marker}\n'
    )
    client.create_error = SbxError(
        "sbx.command_failed",
        {"args": ["create"], "exitCode": 1},
        "create sandbox: sbx exited with code 1",
        raw=raw,
        exit_code=1,
    )
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=library,
        transport=mock_transport(),
        registry_releases=resolver,
    )
    store.create(make_profile(name="opencode-sbx", primary=None))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "launch.registry_unavailable"
    assert factory.passwords == [work_marker]
    assert ("get", registry_password_key("corp")) in credentials.calls
    assert work_marker not in engine.logs.read_text(op.id)
    assert work_marker not in done.model_dump_json(by_alias=True)
    for path in (tmp_path / "ops").rglob("*"):
        if path.is_file():
            assert work_marker not in path.read_text(encoding="utf-8", errors="replace")
    assert engine.scrubber.contains_registered(work_marker) is False
