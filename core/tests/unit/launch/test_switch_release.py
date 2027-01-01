"""Операция переключения профиля на новую версию выпуска ``profile.switch_release`` (T-3.14.10).

Проверяет закрепление версии в профиле, удаление существующей песочницы
(работающей или остановленной) тем же путём, что ``sandbox.remove``, пропуск
шага песочницы, когда её нет, и кодированные ошибки подачи.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.launch.service import LaunchService
from sbx_studio.ops.models import Operation, OperationStatus, OperationStep, StepStatus
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError

from .fakes import LaunchClient, make_profile, make_service


def _step(operation: Operation, step_id: str) -> OperationStep:
    steps = operation.steps or []
    return next(step for step in steps if step.id == step_id)


async def test_switch_release_updates_profile_and_removes_running_sandbox(tmp_path: Path) -> None:
    client = LaunchClient()
    client.add_sandbox("opencode-sbx", state="running")
    service, engine, _profiles, store = make_service(tmp_path, client)
    store.create(make_profile(image_version="1.0.0", name="opencode-sbx"))

    op = service.submit_switch_release("demo", "2.0.0")
    assert op.type == "profile.switch_release"
    assert op.queue_class == "sandbox:opencode-sbx"
    assert op.object == "opencode-sbx"
    assert op.title.code == "op.profile.switch_release"
    assert op.title.params == {"id": "demo", "title": "Profile demo"}
    assert op.params == {"profile_id": "demo", "version": "2.0.0"}
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == ["profile", "sandbox"]
    assert [step.title.code for step in done.steps] == [
        "step.switch.profile",
        "step.switch.sandbox",
    ]
    assert _step(done, "profile").status is StepStatus.SUCCEEDED
    assert _step(done, "profile").detail == {"id": "demo", "version": "2.0.0"}
    assert _step(done, "sandbox").status is StepStatus.SUCCEEDED
    assert _step(done, "sandbox").detail == {"sandbox": "opencode-sbx", "removed": True}
    saved = store.get("demo")
    assert saved is not None
    assert saved.image_version == "2.0.0"
    assert client.remove_calls == ["opencode-sbx"]
    assert "opencode-sbx" not in client.infos


async def test_switch_release_also_removes_stopped_sandbox(tmp_path: Path) -> None:
    client = LaunchClient()
    client.add_sandbox("opencode-sbx", state="stopped")
    service, engine, _profiles, store = make_service(tmp_path, client)
    store.create(make_profile(image_version="1.0.0", name="opencode-sbx"))

    op = service.submit_switch_release("demo", "2.0.0")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "sandbox").status is StepStatus.SUCCEEDED
    assert client.remove_calls == ["opencode-sbx"]
    assert _step(done, "profile").status is StepStatus.SUCCEEDED


async def test_switch_release_skips_sandbox_step_when_sandbox_absent(tmp_path: Path) -> None:
    client = LaunchClient()
    service, engine, _profiles, store = make_service(tmp_path, client)
    store.create(make_profile(image_version="1.0.0", name="opencode-sbx"))

    op = service.submit_switch_release("demo", "1.1.0")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "profile").status is StepStatus.SUCCEEDED
    assert _step(done, "sandbox").status is StepStatus.SKIPPED
    assert _step(done, "sandbox").detail == {"sandbox": "opencode-sbx", "reason": "absent"}
    assert client.remove_calls == []
    saved = store.get("demo")
    assert saved is not None
    assert saved.image_version == "1.1.0"


async def test_switch_release_pins_version_without_previous_version(tmp_path: Path) -> None:
    client = LaunchClient()
    client.add_sandbox("opencode-sbx", state="running")
    service, engine, _profiles, store = make_service(tmp_path, client)
    store.create(make_profile(image_version=None, name="opencode-sbx"))

    op = service.submit_switch_release("demo", "2.0.0")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    saved = store.get("demo")
    assert saved is not None
    assert saved.image_version == "2.0.0"
    assert client.remove_calls == ["opencode-sbx"]


async def test_switch_release_fails_when_sandbox_not_removed(tmp_path: Path) -> None:
    client = LaunchClient()
    client.add_sandbox("opencode-sbx", state="stopped")
    service, engine, _profiles, store = make_service(tmp_path, client)
    store.create(make_profile(image_version="1.0.0", name="opencode-sbx"))
    original_remove = client.remove_sandbox

    def keep_sandbox(name: str, *, on_output: object = None) -> None:
        del on_output
        client.remove_calls.append(name)

    client.remove_sandbox = keep_sandbox  # type: ignore[method-assign]
    try:
        op = service.submit_switch_release("demo", "2.0.0")
        done = await engine.wait_terminal(op.id)
    finally:
        client.remove_sandbox = original_remove  # type: ignore[method-assign]

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sandbox.not_removed"
    assert _step(done, "profile").status is StepStatus.SUCCEEDED
    assert _step(done, "sandbox").status is StepStatus.FAILED
    saved = store.get("demo")
    assert saved is not None
    assert saved.image_version == "2.0.0"


async def test_switch_release_remove_error_fails_sandbox_step(tmp_path: Path) -> None:
    client = LaunchClient()
    client.add_sandbox("opencode-sbx", state="running")
    client.remove_error = SbxError(
        "sbx.command_failed",
        {"args": ["rm", "--force", "opencode-sbx"], "exitCode": 1},
        "remove failed",
        exit_code=1,
    )
    service, engine, _profiles, store = make_service(tmp_path, client)
    store.create(make_profile(image_version="1.0.0", name="opencode-sbx"))

    op = service.submit_switch_release("demo", "2.0.0")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "sbx.command_failed"
    assert _step(done, "profile").status is StepStatus.SUCCEEDED
    assert _step(done, "sandbox").status is StepStatus.FAILED


def test_switch_release_rejects_missing_profile(tmp_path: Path) -> None:
    service, _engine, _profiles, _store = make_service(tmp_path, LaunchClient())

    with pytest.raises(CodeError) as caught:
        service.submit_switch_release("missing", "2.0.0")

    assert caught.value.body.code == "profile.not_found"
    assert caught.value.body.params == {"id": "missing"}


@pytest.mark.parametrize("version", ["", "1.0", "latest", "1.0.0.0", "v2.0.0", "2.0.0-rc1"])
def test_switch_release_rejects_invalid_version(tmp_path: Path, version: str) -> None:
    service, _engine, _profiles, store = make_service(tmp_path, LaunchClient())
    store.create(make_profile(image_version="1.0.0"))

    with pytest.raises(CodeError) as caught:
        service.submit_switch_release("demo", version)

    assert caught.value.body.code == "store.version_invalid"
    assert caught.value.body.params == {"version": version.strip()}


def test_switch_release_rejects_same_version(tmp_path: Path) -> None:
    service, _engine, _profiles, store = make_service(tmp_path, LaunchClient())
    store.create(make_profile(image_version="1.0.0"))

    with pytest.raises(CodeError) as caught:
        service.submit_switch_release("demo", "1.0.0")

    assert caught.value.body.code == "profile.version_same"
    assert caught.value.body.params == {"id": "demo", "version": "1.0.0"}


def test_switch_release_without_sbx_client_is_no_sbx(tmp_path: Path) -> None:
    service, _engine, _profiles, store = make_service(tmp_path, None)
    store.create(make_profile(image_version="1.0.0"))

    with pytest.raises(CodeError) as caught:
        service.submit_switch_release("demo", "2.0.0")

    assert caught.value.body.code == "system.no_sbx"


def test_switch_release_in_demo_mode_is_demo_error(tmp_path: Path) -> None:
    client = LaunchClient()
    base, engine, profiles, store = make_service(tmp_path, client)
    store.create(make_profile(image_version="1.0.0"))
    service = LaunchService(
        profiles=profiles,
        client=client.as_api(),
        engine=engine,
        library=base.library,
        opener=lambda _url: True,
        demo=True,
    )

    with pytest.raises(CodeError) as caught:
        service.submit_switch_release("demo", "2.0.0")

    assert caught.value.body.code == "system.demo"
    assert caught.value.body.params == {"action": "profile.switch_release"}
