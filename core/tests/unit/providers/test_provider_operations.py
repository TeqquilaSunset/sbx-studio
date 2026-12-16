"""Операция провайдера ``provider.switch``: шаги, отказы и отмена (FR-PRV-04)."""

from __future__ import annotations

import asyncio
import json
import time
from pathlib import Path
from typing import Any

from sbx_studio.ops.models import OperationStatus, StepStatus
from sbx_studio.sbx.parsers import SbxError

from .fakes import (
    ProviderClient,
    make_library,
    make_service,
    template,
    write_image,
    write_provider,
)

STEP_IDS = ["check", "rules", "key", "config", "verify"]
OPENCODE_HOSTS = [
    "opencode.ai:443",
    "*.opencode.ai:443",
    "models.dev:443",
    "*.models.dev:443",
]


def _step(operation: Any, step_id: str) -> Any:
    return next(step for step in operation.steps if step.id == step_id)


def _setup(
    tmp_path: Path,
    *,
    provider: str = "corp",
    with_key: bool = True,
    groups: tuple[str, ...] = ("opencode",),
    agent: str = "opencode",
    image: str = "docker.io/library/opencode:0.1.0",
    state: str = "running",
    template_repo: str = "docker.io/library/opencode",
    template_tag: str = "0.1.0",
) -> tuple[ProviderClient, Any, Any, Any]:
    library = make_library(tmp_path)
    if provider == "corp":
        write_provider(library, "corp", env="CORP_API_KEY", groups=groups)
    elif provider == "local":
        write_provider(library, "local", env=None, groups=())
    client = ProviderClient()
    client.templates = [template(repository=template_repo, tag=template_tag)]
    client.add_sandbox("demo", state=state, agent=agent, image=image)
    client.env_vars["demo"] = {"CORP_API_KEY"} if with_key else set()
    service, engine, _library = make_service(tmp_path, client, library=library)
    return client, service, engine, library


async def test_switch_all_steps_success(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)
    client.models_lines = ["corp/corp-model-1"]
    client.policy_applies = True

    op = service.submit_switch("demo", "corp")

    assert op.type == "provider.switch"
    assert op.object == "demo"
    assert op.queue_class == "sandbox:demo"
    assert op.title.code == "op.provider.switch"
    assert op.title.params == {"name": "corp", "sandbox": "demo"}
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == STEP_IDS
    assert all(step.status is StepStatus.SUCCEEDED for step in done.steps)
    assert client.policy_allow_calls == [(OPENCODE_HOSTS, "demo")]
    assert _step(done, "rules").detail == {"added": 4, "total": 4}
    assert client.env_check_calls == [("demo", "CORP_API_KEY")]
    assert len(client.config_writes) == 1
    sandbox, content = client.config_writes[0]
    assert sandbox == "demo"
    data = json.loads(content.decode("utf-8"))
    assert data["provider"]["corp"]["options"]["apiKey"] == "{env:CORP_API_KEY}"
    assert data["model"] == "corp-model-1"
    assert client.agent_models_calls == ["demo"]
    assert _step(done, "verify").detail == {"provider": "corp"}
    log = engine.logs.read_text(op.id)
    assert "agent provider set to corp" in log
    assert "provider corp is active in sandbox demo" in log
    assert client.stop_calls == []
    assert client.wake_calls == []


async def test_switch_same_provider_skips_remaining_steps(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)
    client.config_text["demo"] = json.dumps({"provider": {"corp": {}}})
    client.grant_all("demo", OPENCODE_HOSTS)

    op = service.submit_switch("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert [step.id for step in done.steps] == STEP_IDS
    assert _step(done, "check").status is StepStatus.SUCCEEDED
    assert _step(done, "check").detail == {"changed": False, "current": "corp"}
    for step_id in ("rules", "key", "config", "verify"):
        assert _step(done, step_id).status is StepStatus.SKIPPED
    assert client.config_writes == []
    assert client.config_removes == []
    assert client.policy_allow_calls == []
    assert client.env_check_calls == []
    assert client.agent_models_calls == []


async def test_switch_null_removes_config_returns_image_provider(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)
    client.config_text["demo"] = json.dumps({"provider": {"corp": {}}})

    op = service.submit_switch("demo", None)
    assert op.title.params == {"name": None, "sandbox": "demo"}
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "check").detail == {"changed": True, "current": "corp"}
    assert _step(done, "rules").status is StepStatus.SKIPPED
    assert _step(done, "key").status is StepStatus.SKIPPED
    assert client.config_removes == ["demo"]
    assert client.config_writes == []
    assert _step(done, "verify").status is StepStatus.SKIPPED
    assert _step(done, "verify").detail == {"reason": "no_provider"}


async def test_switch_null_without_config_is_noop(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)
    client.config_text["demo"] = None

    op = service.submit_switch("demo", None)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "check").detail == {"changed": False, "current": None}
    assert client.config_removes == []
    assert _step(done, "config").status is StepStatus.SKIPPED


async def test_switch_provider_without_key_skips_key_step(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(
        tmp_path, provider="local", with_key=False, groups=()
    )
    client.models_lines = ["local/corp-model-1"]

    op = service.submit_switch("demo", "local")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "rules").status is StepStatus.SKIPPED
    assert _step(done, "key").status is StepStatus.SKIPPED
    assert _step(done, "config").status is StepStatus.SUCCEEDED
    assert client.env_check_calls == []


async def test_switch_rewrites_broken_config(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)
    client.config_text["demo"] = "{broken"
    client.models_lines = ["corp/corp-model-1"]

    op = service.submit_switch("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "check").detail == {"changed": True, "current": None}
    assert len(client.config_writes) == 1


async def test_switch_missing_or_stopped_sandbox_fails_check(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)
    del client.infos["demo"]

    op = service.submit_switch("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "provider.sandbox_not_running"
    assert done.error.params == {"name": "demo", "state": "not_found"}
    assert _step(done, "check").status is StepStatus.FAILED
    assert client.config_writes == []

    other = tmp_path / "stopped"
    _client2, service2, engine2, _library2 = _setup(other, state="stopped")
    op2 = service2.submit_switch("demo", "corp")
    done2 = await engine2.wait_terminal(op2.id)
    assert done2.status is OperationStatus.FAILED
    assert done2.error is not None
    assert done2.error.code == "provider.sandbox_not_running"
    assert done2.error.params == {"name": "demo", "state": "stopped"}


async def test_switch_shell_image_fails_agent_unsupported(tmp_path: Path) -> None:
    library = make_library(tmp_path)
    write_provider(library, "corp", env="CORP_API_KEY", groups=())
    write_image(library, "shellimg", agent="shell")
    client = ProviderClient()
    client.templates = [template(repository="docker.io/library/shellimg", tag="1.0.0")]
    client.add_sandbox(
        "demo",
        image="docker.io/library/shellimg:1.0.0",
        image_digest="sha256:x",
        agent="shell",
    )
    service, engine, _library = make_service(tmp_path, client, library=library)

    op = service.submit_switch("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "provider.agent_unsupported"
    assert done.error.params == {"sandbox": "demo", "agent": "shell"}
    assert _step(done, "check").status is StepStatus.FAILED
    assert client.config_writes == []


async def test_switch_unknown_provider_fails_check(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)

    op = service.submit_switch("demo", "ghost")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "provider.not_found"
    assert done.error.params == {"value": "ghost"}
    assert _step(done, "check").status is StepStatus.FAILED
    assert client.config_writes == []


async def test_switch_rules_incomplete_fails_rules_step(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)
    client.policy_applies = False

    op = service.submit_switch("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "provider.rules_incomplete"
    assert done.error.params == {"missing": 4}
    assert _step(done, "rules").status is StepStatus.FAILED
    assert client.config_writes == []
    assert client.env_check_calls == []


async def test_switch_rules_already_granted_skip_rules_step(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)
    client.grant_all("demo", OPENCODE_HOSTS)
    client.models_lines = ["corp/corp-model-1"]

    op = service.submit_switch("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    rules = _step(done, "rules")
    assert rules.status is StepStatus.SKIPPED
    assert rules.detail == {"added": 0, "total": 4}
    assert client.policy_allow_calls == []
    assert len(client.config_writes) == 1


async def test_switch_denied_host_is_not_granted(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)
    client.deny("demo", ["opencode.ai:443"])
    client.models_lines = ["corp/corp-model-1"]

    op = service.submit_switch("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    granted = [host for host in OPENCODE_HOSTS if host != "opencode.ai:443"]
    assert client.policy_allow_calls == [(granted, "demo")]
    log = engine.logs.read_text(op.id)
    assert "host opencode.ai:443 stays denied by a local rule" in log


async def test_switch_key_missing_fails_key_step(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path, with_key=False)

    op = service.submit_switch("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "provider.key_missing"
    assert done.error.params == {"provider": "corp", "env": "CORP_API_KEY"}
    assert done.error.hints == ["provider.hint.recreate_sandbox"]
    assert _step(done, "key").status is StepStatus.FAILED
    assert client.config_writes == []
    assert client.agent_models_calls == []


async def test_switch_config_write_error_fails_config_step(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)
    client.write_error = SbxError(
        "sbx.command_failed",
        {"args": ["exec"], "exitCode": 1},
        "tee failed",
        exit_code=1,
    )

    op = service.submit_switch("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert _step(done, "config").status is StepStatus.FAILED
    assert client.agent_models_calls == []


async def test_switch_verify_failed_when_models_not_found(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)
    client.models_lines = ["corp/other-model"]

    op = service.submit_switch("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.FAILED
    assert done.error is not None
    assert done.error.code == "provider.verify_failed"
    assert done.error.params == {"provider": "corp", "sandbox": "demo"}
    assert _step(done, "verify").status is StepStatus.FAILED
    assert len(client.config_writes) == 1


async def test_switch_verify_uses_default_model_alone(tmp_path: Path) -> None:
    library = make_library(tmp_path)
    write_provider(
        library,
        "corp",
        env="CORP_API_KEY",
        groups=(),
        models=(("model-a", None, None, None),),
        default_model="model-default",
    )
    client = ProviderClient()
    client.templates = [template()]
    client.add_sandbox("demo")
    client.env_vars["demo"] = {"CORP_API_KEY"}
    client.models_lines = ["corp/model-default"]
    service, engine, _library = make_service(tmp_path, client, library=library)

    op = service.submit_switch("demo", "corp")
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "verify").status is StepStatus.SUCCEEDED


async def test_switch_cancel_during_config_interrupts(tmp_path: Path) -> None:
    client, service, engine, _library = _setup(tmp_path)
    client.block_write = True

    op = service.submit_switch("demo", "corp")
    for _ in range(500):
        if client.write_started.is_set():
            break
        await asyncio.sleep(0.01)
    assert client.write_started.is_set()

    cancel_at = time.monotonic()
    engine.cancel(op.id)
    done = await engine.wait_terminal(op.id, timeout=5.0)

    assert done.status is OperationStatus.INTERRUPTED
    assert time.monotonic() - cancel_at < 2.0
    assert client.cancel_active_calls >= 1
    assert _step(done, "config").status is StepStatus.FAILED or (
        _step(done, "config").status is StepStatus.SKIPPED
    )


async def test_switch_null_restores_image_provider_config(tmp_path: Path) -> None:
    """Возврат к провайдеру образа восстанавливает его конфигурацию, а не снимает её."""
    client, service, engine, library = _setup(tmp_path)
    write_image(library, "opencode", provider="corp", version="0.1.0")
    client.config_text["demo"] = json.dumps({"provider": {"other": {}}})
    client.grant_all("demo", OPENCODE_HOSTS)
    client.models_lines = ["corp/corp-model-1"]

    op = service.submit_switch("demo", None)
    done = await engine.wait_terminal(op.id)

    assert done.status is OperationStatus.SUCCEEDED
    assert _step(done, "check").detail == {"changed": True, "current": "other"}
    assert client.config_removes == []
    assert len(client.config_writes) == 1
    data = json.loads(client.config_writes[0][1].decode("utf-8"))
    assert list(data["provider"]) == ["corp"]
    assert client.env_check_calls == [("demo", "CORP_API_KEY")]
    assert _step(done, "verify").detail == {"provider": "corp"}
