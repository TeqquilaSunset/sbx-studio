"""Заглушки тестов провайдеров: клиент sbx, библиотека, служба и документы."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any, cast

from pydantic import JsonValue

from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.providers.service import ProviderService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import (
    CustomSecretInfo,
    PolicyRule,
    PolicyRules,
    SandboxInfo,
    SecretInfo,
    SecretsList,
    TemplateImage,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore


def make_engine(tmp_path: Path) -> OperationEngine:
    root = tmp_path / "ops"
    return OperationEngine(
        EventBus(),
        OperationLogs(root),
        OperationHistory(root),
        SecretScrubber(),
        cancel_grace=0.5,
    )


def make_library(tmp_path: Path) -> LibraryService:
    settings = SettingsStore(tmp_path / "library-settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib", "Test library")
    return library


def template(
    repository: str = "docker.io/library/opencode",
    tag: str = "0.1.0",
    digest: str = "sha256:template",
) -> TemplateImage:
    return TemplateImage(
        id=digest,
        repository=repository,
        tag=tag,
        digest=digest,
        flavor="opencode",
    )


def write_provider(
    library: LibraryService,
    name: str = "corp",
    *,
    env: str | None = "CORP_API_KEY",
    host: str | None = None,
    groups: tuple[str, ...] = (),
    host_services: tuple[str, ...] = (),
    models: tuple[tuple[str, str | None, int | None, int | None], ...] = (
        ("corp-model-1", "Corp Model 1", 8192, 2048),
    ),
    default_model: str | None = "corp-model-1",
    certificates: tuple[str, ...] = (),
    local: bool = False,
    title: str = "Corp Provider",
    endpoint: str = "https://corp.example.test/v1",
) -> None:
    lines = [
        "schema: 1",
        f"title: {title}",
        f"endpoint: {endpoint}",
    ]
    if local:
        lines.append("local: true")
    if env is not None:
        lines += ["auth:", "  secret:", "    env: " + env]
    elif host is not None:
        lines += ["auth:", "  secret:", "    host: " + host]
    if groups or host_services:
        lines.append("network:")
        if groups:
            lines.append("  groups:")
            lines += [f"    - {group}" for group in groups]
        if host_services:
            lines.append("  hostServices:")
            lines += [f"    - {service}" for service in host_services]
    if certificates:
        lines.append("certificates:")
        lines += [f"  - {cert}" for cert in certificates]
    if models:
        lines.append("models:")
        for model_id, model_title, context, output in models:
            lines.append(f"  - id: {model_id}")
            if model_title:
                lines.append(f"    title: {model_title}")
            if context is not None:
                lines.append(f"    context: {context}")
            if output is not None:
                lines.append(f"    output: {output}")
    if default_model:
        lines.append(f"defaultModel: {default_model}")
    path = library.current().root / "providers" / f"{name}.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def write_image(
    library: LibraryService,
    name: str,
    *,
    provider: str | None = None,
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


class ProviderClient:
    """Клиент sbx для провайдеров: песочницы, конфигурация и правила в памяти."""

    def __init__(self) -> None:
        self.infos: dict[str, SandboxInfo] = {}
        self.templates: list[TemplateImage] = []
        self.config_text: dict[str, str | None] = {}
        self.secret_envs: set[str] = set()
        self.service_secrets: list[SecretInfo] = []
        self.env_vars: dict[str, set[str]] = {}
        self.models_lines: list[str] = []
        self.rules: list[PolicyRule] = []
        self.policy_applies = True
        self.write_error: Exception | None = None
        self.block_write = False
        self.write_started = threading.Event()
        self.write_release = threading.Event()
        self.cancel_active_calls = 0
        self.calls: list[tuple[object, ...]] = []
        self.config_reads: list[str] = []
        self.config_writes: list[tuple[str, bytes]] = []
        self.config_removes: list[str] = []
        self.list_templates_calls = 0
        self.policy_allow_calls: list[tuple[list[str], str]] = []
        self.env_check_calls: list[tuple[str, str]] = []
        self.agent_models_calls: list[str] = []
        self.stop_calls: list[str] = []
        self.wake_calls: list[str] = []
        self.list_secrets_calls: list[str | None] = []
        self.list_secrets_error: Exception | None = None

    def as_api(self) -> SbxApi:
        return cast(SbxApi, self)

    def add_sandbox(
        self,
        name: str,
        *,
        state: str = "running",
        agent: str = "opencode",
        image: str = "docker.io/library/opencode:0.1.0",
        image_digest: str = "",
    ) -> SandboxInfo:
        info = SandboxInfo(
            id=f"id-{name}",
            name=name,
            agent=agent,
            state=state,
            image=image,
            image_digest=image_digest,
        )
        self.infos[name] = info
        return info

    def grant_all(self, sandbox: str, hosts: list[str]) -> None:
        self.rules.append(
            PolicyRule(
                id="seed-rule",
                resource_type="network",
                decision="allow",
                resources=list(hosts),
                sandbox_id=sandbox,
                editable=True,
                provenance={"created_via": "added"},
            )
        )

    def deny(self, sandbox: str, hosts: list[str]) -> None:
        self.rules.append(
            PolicyRule(
                id=f"deny-{len(self.rules)}",
                resource_type="network",
                decision="deny",
                resources=list(hosts),
                sandbox_id=sandbox,
                editable=True,
                provenance={"created_via": "added"},
            )
        )

    def inspect(self, name: str, *, on_output: Any = None) -> SandboxInfo:
        del on_output
        self.calls.append(("inspect", name))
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

    def list_all_templates(self, *, on_output: Any = None) -> list[TemplateImage]:
        del on_output
        self.list_templates_calls += 1
        return [item.model_copy(deep=True) for item in self.templates]

    def list_secrets(self, sandbox: str | None = None, *, on_output: Any = None) -> SecretsList:
        del on_output
        self.list_secrets_calls.append(sandbox)
        if self.list_secrets_error is not None:
            raise self.list_secrets_error
        return SecretsList(
            secrets=[item.model_copy(deep=True) for item in self.service_secrets],
            custom_secrets=[
                CustomSecretInfo(scope="global", env=env, value="(stored)")
                for env in sorted(self.secret_envs)
            ],
        )

    def read_agent_config(self, sandbox: str, *, on_output: Any = None) -> str | None:
        del on_output
        self.calls.append(("read_agent_config", sandbox))
        self.config_reads.append(sandbox)
        return self.config_text.get(sandbox)

    def write_agent_config(self, sandbox: str, content: bytes, *, on_output: Any = None) -> None:
        del on_output
        self.calls.append(("write_agent_config", sandbox))
        if self.block_write:
            self.write_started.set()
            self.write_release.wait(timeout=5.0)
            if self.cancel_active_calls:
                raise SbxError("sbx.cancelled", {"args": []}, "write cancelled")
        if self.write_error is not None:
            raise self.write_error
        self.config_writes.append((sandbox, content))

    def remove_agent_config(self, sandbox: str, *, on_output: Any = None) -> None:
        del on_output
        self.calls.append(("remove_agent_config", sandbox))
        self.config_removes.append(sandbox)

    def stop_agent_server(self, sandbox: str, *, on_output: Any = None) -> None:
        del on_output
        self.stop_calls.append(sandbox)

    def wake_agent(self, sandbox: str, *, on_output: Any = None) -> None:
        del on_output
        self.wake_calls.append(sandbox)

    def agent_models(self, sandbox: str, *, on_output: Any = None) -> list[str]:
        del on_output
        self.agent_models_calls.append(sandbox)
        return list(self.models_lines)

    def sandbox_has_env(self, sandbox: str, env: str, *, on_output: Any = None) -> bool:
        del on_output
        self.env_check_calls.append((sandbox, env))
        return env in self.env_vars.get(sandbox, set())

    def policy_list(self, *, on_output: Any = None) -> PolicyRules:
        del on_output
        return PolicyRules(rules=[rule.model_copy(deep=True) for rule in self.rules])

    def policy_allow(
        self,
        resources: Any,
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str:
        del protocol
        items = [resources] if isinstance(resources, str) else list(resources)
        name = sandbox or ""
        self.policy_allow_calls.append((items, name))
        self.calls.append(("policy_allow", name, items))
        if self.policy_applies:
            self.rules.append(
                PolicyRule(
                    id=f"added-{len(self.rules)}",
                    resource_type="network",
                    decision="allow",
                    resources=items,
                    sandbox_id=name,
                    editable=True,
                    provenance={"created_via": "added"},
                )
            )
        return "Added network allow rule"

    def cancel_active(self) -> int:
        self.cancel_active_calls += 1
        self.write_release.set()
        return 1


def make_service(
    tmp_path: Path,
    client: ProviderClient | None,
    *,
    library: LibraryService | None = None,
) -> tuple[ProviderService, OperationEngine, LibraryService]:
    engine = make_engine(tmp_path)
    bound = library if library is not None else make_library(tmp_path)
    service = ProviderService(
        engine=engine,
        library=bound,
        client=client.as_api() if client is not None else None,
    )
    return service, engine, bound


def provider_params() -> dict[str, JsonValue]:
    return {}
