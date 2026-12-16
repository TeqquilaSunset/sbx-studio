"""Операция запуска профиля ``profile.launch``: шаги F-01, отмена, секреты (T-2.4)."""

from __future__ import annotations

import asyncio
import hashlib
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import pytest

from sbx_studio.distribution.passport import checksum_path_for, file_sha256, write_checksum
from sbx_studio.launch import operations as launch_ops
from sbx_studio.launch.plan import DEFAULT_NO_PROXY
from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.profiles.models import ProfilePort, ProfileWorkspace
from sbx_studio.sandboxes import ports as sandbox_ports
from sbx_studio.sandboxes.ports import PortCheck
from sbx_studio.shared.problems import CodeError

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
        transport=mock_transport(session=401),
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
    assert opened == ["http://127.0.0.1:14196"]
    assert _step(done, "wait").detail["seconds"] >= 0
    assert _step(done, "guard").detail == {"protected": True}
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
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    opened: list[str] = []
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        opener=opened.append,
        transport=mock_transport(session=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert client.create_calls == []
    assert client.start_calls == []
    assert client.password_calls == []
    assert client.wake_calls == []
    assert client.policy_allow_calls == []
    sandbox_step = _step(done, "sandbox")
    assert sandbox_step.status is StepStatus.SKIPPED
    assert sandbox_step.detail == {"existing": True, "state": "running"}
    assert _step(done, "password").status is StepStatus.SKIPPED
    server_step = _step(done, "server")
    assert server_step.status is StepStatus.SKIPPED
    assert server_step.detail == {"existing": True}
    rules_step = _step(done, "rules")
    assert rules_step.status is StepStatus.SKIPPED
    assert rules_step.detail == {"added": 0, "total": 4}
    assert opened == ["http://127.0.0.1:4096"]
    assert _step(done, "done").detail == {
        "address": "http://127.0.0.1:4096",
        "sandbox": "opencode-sbx",
        "protected": True,
    }


async def test_stopped_sandbox_is_started_without_password_or_wake(tmp_path: Path) -> None:
    work, _extra = _host_setup(tmp_path)
    client = LaunchClient()
    client.templates = [template()]
    client.add_sandbox(
        "opencode-sbx",
        state="stopped",
        mounts=[f"{work}:/c/work/project"],
        workspace=str(work),
    )
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
        transport=mock_transport(session=401),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert client.start_calls == ["opencode-sbx"]
    assert client.create_calls == []
    assert client.password_calls == []
    assert client.wake_calls == []
    assert client.infos["opencode-sbx"].state == "running"
    assert _step(done, "sandbox").status is StepStatus.SUCCEEDED
    server_step = _step(done, "server")
    assert server_step.status is StepStatus.SKIPPED
    assert server_step.detail == {"existing": True}
    assert _step(done, "done").detail["address"] == "http://127.0.0.1:4096"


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
        transport=mock_transport(session=401),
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
        transport=mock_transport(session=401),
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
        transport=mock_transport(session=401),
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
        transport=mock_transport(root=200, session=200),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    guard_step = _step(done, "guard")
    assert guard_step.status is StepStatus.SUCCEEDED
    assert guard_step.detail == {"protected": False}
    done_step = _step(done, "done")
    assert done_step.detail["protected"] is False
    log = engine.logs.read_text(op.id)
    assert "server answers without a password" in log
    assert "warning" in log.lower()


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
        transport=mock_transport(session=401),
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


async def test_cancel_during_wait_interrupts_within_tick(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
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

    async def hanging_check(host_port: int, **kwargs: Any) -> PortCheck:
        del host_port, kwargs
        started.set()
        await asyncio.sleep(5.0)
        return PortCheck(reachable=False)

    monkeypatch.setattr(sandbox_ports, "check_port", hanging_check)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=make_library(tmp_path),
    )
    store.create(make_profile(name="opencode-sbx", primary=work))

    op = service.submit("demo")
    await _wait_started(started)
    cancel_at = time.monotonic()
    engine.cancel(op.id)
    done = await engine.wait_terminal(op.id, timeout=3.0)
    elapsed = time.monotonic() - cancel_at

    assert done.status is OperationStatus.INTERRUPTED
    assert elapsed < 0.5
    assert _step(done, "wait").status is StepStatus.SKIPPED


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
        transport=mock_transport(session=401),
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
