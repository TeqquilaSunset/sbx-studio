"""Заглушки тестов запуска профиля: клиент sbx, двигатель, библиотека, профиль."""

from __future__ import annotations

import base64
import hashlib
import threading
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any, cast

import httpx
from pydantic import JsonValue

from sbx_studio.events.bus import EventBus
from sbx_studio.launch.service import LaunchService
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.platform.terminal import TerminalWindow
from sbx_studio.profiles.models import (
    CredentialRef,
    OpenClient,
    Profile,
    ProfileLaunch,
    ProfileNetwork,
    ProfilePort,
    ProfileResources,
    ProfileSandbox,
    ProfileServer,
    ProfileWorkspace,
    ProfileWorkspaces,
    SandboxMode,
    SkillsMode,
)
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.registry.resolution import (
    RegistryReleaseResolution,
    RegistryReleaseState,
)
from sbx_studio.sandboxes.terminal import TerminalSession
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import (
    CustomSecretInfo,
    PolicyRule,
    PolicyRules,
    PortMapping,
    SandboxInfo,
    SandboxSummary,
    SecretsList,
    TemplateImage,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import DefaultResources, SettingsStore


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
    """Библиотека со стартовым набором (образ opencode 0.1.0 и группа opencode)."""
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
        created_at="2026-12-16T10:00:00Z",
        size=1024,
    )


class LaunchClient:
    """Клиент sbx для запуска профиля: состояние в памяти, вызовы записаны.

    Значение пароля не сохраняется в списках вызовов: хранится только его хеш,
    чтобы тест с маркером мог убедиться, что значение дошло до адаптера, не
    оставляя маркера в аргументах заглушки.
    """

    def __init__(self) -> None:
        self.templates: list[TemplateImage] = []
        self.infos: dict[str, SandboxInfo] = {}
        self.summaries: dict[str, SandboxSummary] = {}
        self.rules: list[PolicyRule] = []
        self.mount_targets: dict[str, str] = {}
        self.load_adds_template: TemplateImage | None = None
        self.policy_applies = True
        self.create_state = "running"
        self.create_error: Exception | None = None
        self.start_error: Exception | None = None
        self.remove_error: Exception | None = None
        self.block_create = False
        self.create_started = threading.Event()
        self.create_release = threading.Event()
        self.block_start = False
        self.start_started = threading.Event()
        self.start_release = threading.Event()
        self.echo_password = False
        self.events: list[str] = []
        self.calls: list[tuple[object, ...]] = []
        self.create_calls: list[dict[str, Any]] = []
        self.start_calls: list[str] = []
        self.remove_calls: list[str] = []
        self.wake_calls: list[str] = []
        self.link_calls: list[tuple[str, str]] = []
        self.password_calls: list[str] = []
        self.password_hash: str | None = None
        self.template_load_calls: list[str] = []
        self.policy_allow_calls: list[tuple[list[str], str]] = []
        self.inspect_calls: list[str] = []
        self.list_sandboxes_calls = 0
        self.cancel_active_calls = 0
        self.ports: dict[str, list[PortMapping]] = {}
        self.server_ports: dict[str, str] = {}
        self.port_set_calls: list[tuple[str, int]] = []
        self.publish_calls: list[tuple[str, str]] = []
        self.secret_envs: set[str] = set()
        self.sandbox_env_vars: dict[str, set[str]] = {}
        self.env_check_calls: list[tuple[str, str]] = []
        self.config_writes: list[tuple[str, bytes]] = []
        self.config_remove_calls: list[str] = []
        self.list_secrets_calls: list[str | None] = []
        self.agent_models_lines: list[str] = []

    def as_api(self) -> SbxApi:
        return cast(SbxApi, self)

    def add_sandbox(
        self,
        name: str,
        *,
        state: str = "running",
        agent: str = "opencode",
        mounts: Sequence[str] = (),
        workspace: str = "",
        workspaces: Sequence[str] = (),
        ports: Sequence[PortMapping] | None = None,
        server_port: str = "4096",
    ) -> SandboxInfo:
        info = SandboxInfo(
            id=f"id-{name}",
            name=name,
            agent=agent,
            state=state,
            workspace=workspace,
        )
        self.infos[name] = info
        self.summaries[name] = SandboxSummary(
            name=name,
            id=f"id-{name}",
            agent=agent,
            status=state,
            mounts=list(mounts),
            workspaces=list(workspaces) or ([workspace] if workspace else []),
        )
        self.ports.setdefault(name, list(ports or []))
        self.server_ports.setdefault(name, server_port)
        return info

    def grant_all(self, sandbox: str, hosts: Sequence[str]) -> None:
        if hosts:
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

    def deny(self, sandbox: str, hosts: Sequence[str]) -> None:
        """Локальное правило ``deny`` песочницы - решение пользователя."""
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

    def allow_globally(self, hosts: Sequence[str]) -> None:
        """Глобальное правило ``allow`` сети (без ``sandbox_id``)."""
        self.rules.append(
            PolicyRule(
                id=f"global-{len(self.rules)}",
                scope="global",
                applies_to="all",
                resource_type="network",
                decision="allow",
                resources=list(hosts),
                editable=True,
                provenance={"created_via": "added"},
            )
        )

    def _no_route_error(self, args: list[str], raw: str) -> SbxError:
        return SbxError(
            "sbx.command_failed",
            {"args": cast(JsonValue, list(args)), "exitCode": 1},
            "fake launch client: unexpected call",
            raw=raw,
            exit_code=1,
        )

    # --- чтение -------------------------------------------------------------

    def list_sandboxes(self, *, on_output: Any = None) -> list[SandboxSummary]:
        del on_output
        self.list_sandboxes_calls += 1
        result: list[SandboxSummary] = []
        for name, info in self.infos.items():
            summary = self.summaries.get(name)
            mounts = list(summary.mounts) if summary is not None else []
            workspaces = list(summary.workspaces) if summary is not None else []
            result.append(
                SandboxSummary(
                    name=name,
                    id=info.id or f"id-{name}",
                    agent=info.agent,
                    status=info.state,
                    mounts=mounts,
                    workspaces=workspaces,
                )
            )
        return result

    def inspect(self, name: str, *, on_output: Any = None) -> SandboxInfo:
        del on_output
        self.inspect_calls.append(name)
        self.calls.append(("inspect", name))
        info = self.infos.get(name)
        if info is None:
            raise self._no_route_error(
                ["inspect", name, "--format", "json"],
                f"sandbox '{name}' not found",
            )
        return info.model_copy(deep=True)

    def list_all_templates(self, *, on_output: Any = None) -> list[TemplateImage]:
        del on_output
        return [item.model_copy(deep=True) for item in self.templates]

    def policy_list(self, *, on_output: Any = None) -> PolicyRules:
        del on_output
        return PolicyRules(rules=[rule.model_copy(deep=True) for rule in self.rules])

    def list_secrets(self, sandbox: str | None = None, *, on_output: Any = None) -> SecretsList:
        del on_output
        self.list_secrets_calls.append(sandbox)
        return SecretsList(
            custom_secrets=[
                CustomSecretInfo(scope="global", env=env, value="(stored)")
                for env in sorted(self.secret_envs)
            ]
        )

    def sandbox_has_env(self, sandbox: str, env: str, *, on_output: Any = None) -> bool:
        del on_output
        self.env_check_calls.append((sandbox, env))
        self.events.append("sandbox_has_env")
        return env in self.sandbox_env_vars.get(sandbox, set())

    def write_agent_config(self, sandbox: str, content: bytes, *, on_output: Any = None) -> None:
        del on_output
        self.config_writes.append((sandbox, content))
        self.calls.append(("write_agent_config", sandbox))
        self.events.append("write_agent_config")

    def remove_agent_config(self, sandbox: str, *, on_output: Any = None) -> None:
        del on_output
        self.config_remove_calls.append(sandbox)
        self.calls.append(("remove_agent_config", sandbox))
        self.events.append("remove_agent_config")

    def read_agent_config(self, sandbox: str, *, on_output: Any = None) -> str | None:
        del sandbox, on_output
        return None

    def stop_agent_server(self, sandbox: str, *, on_output: Any = None) -> None:
        del on_output
        self.calls.append(("stop_agent_server", sandbox))
        self.events.append("stop_agent_server")

    def agent_models(self, sandbox: str, *, on_output: Any = None) -> list[str]:
        del sandbox, on_output
        return list(self.agent_models_lines)

    def list_ports(self, name: str, *, on_output: Any = None) -> list[PortMapping]:
        del on_output
        return [item.model_copy(deep=True) for item in self.ports.get(name, [])]

    def publish_port(self, name: str, spec: str, *, on_output: Any = None) -> list[PortMapping]:
        del on_output
        self.publish_calls.append((name, spec))
        self.events.append("publish_port")
        host_ip, host, sandbox_port = spec.split(":")
        self.ports.setdefault(name, []).append(
            PortMapping(host_ip=host_ip, host_port=int(host), sandbox_port=int(sandbox_port))
        )
        return self.list_ports(name)

    def agent_server_port(self, sandbox: str, *, on_output: Any = None) -> str:
        del on_output
        return self.server_ports.get(sandbox, "4096")

    def set_agent_server_port(self, sandbox: str, port: int, *, on_output: Any = None) -> None:
        del on_output
        self.port_set_calls.append((sandbox, port))
        self.server_ports[sandbox] = str(port)
        self.events.append("set_agent_server_port")

    # --- команды ------------------------------------------------------------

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
        skills: SkillsMode | None = None,
        on_output: Any = None,
    ) -> SandboxInfo:
        self.create_calls.append(
            {
                "name": name,
                "template": template,
                "template_pull": template_pull,
                "agent": agent,
                "workspaces": list(workspaces),
                "env": dict(env or {}),
                "cpus": cpus,
                "memory": memory,
                "publish": list(publish),
                "skills": skills,
            }
        )
        self.calls.append(("create_sandbox", name))
        self.events.append("create_sandbox")
        if self.block_create:
            self.create_started.set()
            self.create_release.wait(timeout=5.0)
            if self.create_release.is_set() and self.cancel_active_calls:
                raise SbxError("sbx.cancelled", {"args": []}, "create cancelled")
        if on_output is not None:
            on_output("stdout", f"Created sandbox {name}")
        if self.create_error is not None:
            raise self.create_error
        mounts: list[str] = []
        for host, target in self.mount_targets.items():
            if host in workspaces or any(spec.startswith(f"{host}:") for spec in workspaces):
                mounts.append(f"{host}:{target}")
        primary = workspaces[0] if workspaces else ""
        mappings: list[PortMapping] = []
        for spec in publish:
            host_ip, host, sandbox_port = spec.split(":")
            mappings.append(
                PortMapping(host_ip=host_ip, host_port=int(host), sandbox_port=int(sandbox_port))
            )
        info = self.add_sandbox(
            name,
            state=self.create_state,
            agent=agent,
            mounts=mounts,
            workspace=primary,
            workspaces=workspaces,
            ports=mappings,
            # Новая песочница: сервер агента ещё слушает порт образа (4096).
            server_port="4096",
        )
        return info.model_copy(deep=True)

    def start_sandbox(self, name: str, *, on_output: Any = None) -> None:
        del on_output
        self.start_calls.append(name)
        self.calls.append(("start_sandbox", name))
        self.events.append("start_sandbox")
        if self.block_start:
            self.start_started.set()
            self.start_release.wait(timeout=5.0)
            if self.start_release.is_set() and self.cancel_active_calls:
                raise SbxError("sbx.cancelled", {"args": []}, "start cancelled")
        if self.start_error is not None:
            raise self.start_error
        info = self.infos.get(name)
        if info is None:
            raise self._no_route_error(["run", "--name", name], f"sandbox '{name}' not found")
        info.state = "running"

    def remove_sandbox(self, name: str, *, on_output: Any = None) -> None:
        del on_output
        self.remove_calls.append(name)
        self.calls.append(("remove_sandbox", name))
        self.events.append("remove_sandbox")
        if self.remove_error is not None:
            raise self.remove_error
        self.infos.pop(name, None)
        self.summaries.pop(name, None)

    def wake_agent(self, sandbox: str, *, on_output: Any = None) -> None:
        self.wake_calls.append(sandbox)
        self.calls.append(("wake_agent", sandbox))
        self.events.append("wake_agent")
        if on_output is not None:
            on_output("stdout", f"woke agent in {sandbox}")

    def set_agent_password(self, sandbox: str, value: str, *, on_output: Any = None) -> None:
        self.password_calls.append(sandbox)
        self.password_hash = hashlib.sha256(value.encode("utf-8")).hexdigest()
        self.calls.append(("set_agent_password", sandbox))
        self.events.append("set_agent_password")
        if self.echo_password and on_output is not None:
            # Худший случай: CLI печатает полученное значение — сокрытие обязано убрать.
            on_output("stdout", f"password set: {value}")

    def link_workspace(self, sandbox: str, target: str, *, on_output: Any = None) -> None:
        del on_output
        self.link_calls.append((sandbox, target))
        self.calls.append(("link_workspace", sandbox, target))
        self.events.append("link_workspace")

    def policy_allow(
        self,
        resources: Sequence[str] | str,
        *,
        sandbox: str | None = None,
        protocol: str | None = None,
    ) -> str:
        del protocol
        items = [resources] if isinstance(resources, str) else list(resources)
        name = sandbox or ""
        self.policy_allow_calls.append((items, name))
        self.calls.append(("policy_allow", name, items))
        self.events.append("policy_allow")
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

    def template_load(self, tar: str, *, on_output: Any = None) -> None:
        self.template_load_calls.append(tar)
        self.calls.append(("template_load", tar))
        self.events.append("template_load")
        if on_output is not None:
            on_output("stdout", f"Loaded template {tar}")
        if self.load_adds_template is not None:
            self.templates.append(self.load_adds_template.model_copy(deep=True))

    def cancel_active(self) -> int:
        self.cancel_active_calls += 1
        self.create_release.set()
        self.start_release.set()
        return 1


class FakeRegistryReleases:
    """Порт поиска реестрового выпуска: заранее заданный исход и запись вызовов."""

    def __init__(
        self,
        resolution: RegistryReleaseResolution | None = None,
        *,
        error: Exception | None = None,
    ) -> None:
        self.resolution = resolution
        self.error = error
        self.calls: list[tuple[str, str, str]] = []

    async def resolve(
        self,
        library: Any,
        image: str,
        version: str,
        *,
        register_secret: Callable[[str], None] | None = None,
    ) -> RegistryReleaseResolution | None:
        del register_secret
        self.calls.append((library.id, image, version))
        if self.error is not None:
            raise self.error
        return self.resolution


def registry_resolution(
    state: RegistryReleaseState = RegistryReleaseState.READY,
    *,
    store: str = "corp",
    store_title: str = "Corp Nexus",
    image: str = "opencode",
    version: str = "0.1.0",
    reference: str = "nexus.corp.local:8443/sbx/opencode:0.1.0",
    digest: str | None = "sha256:abc",
    expected_digest: str | None = "sha256:abc",
    actual_digest: str | None = "sha256:abc",
    source: Any = "publication",
    reason: str | None = None,
) -> RegistryReleaseResolution:
    return RegistryReleaseResolution(
        state=state,
        store=store,
        store_title=store_title,
        image=image,
        version=version,
        reference=reference,
        digest=digest,
        expected_digest=expected_digest,
        actual_digest=actual_digest,
        source=source,
        reason=reason,
    )


def make_profile(
    profile_id: str = "demo",
    *,
    image: str = "opencode",
    image_version: str | None = None,
    provider: str | None = None,
    name: str = "opencode-sbx",
    mode: SandboxMode = "server",
    primary: Path | str | None = None,
    additional: Sequence[ProfileWorkspace] = (),
    env: Mapping[str, str] | None = None,
    ports: Sequence[ProfilePort] = (),
    cpus: int | None = None,
    memory: str | None = None,
    extra_allow: Sequence[str] = (),
    open_client: OpenClient = "browser",
    build_if_missing: bool = True,
    workspace_link: bool = True,
    server_port: int | None = 4096,
    credential_ref: CredentialRef = "memory",
    skills: SkillsMode | None = None,
) -> Profile:
    return Profile(
        id=profile_id,
        title=f"Profile {profile_id}",
        library=None,
        image=image,
        image_version=image_version,
        provider=provider,
        sandbox=ProfileSandbox(
            name=name,
            mode=mode,
            workspaces=ProfileWorkspaces(
                primary=str(primary) if primary is not None else None,
                additional=list(additional),
            ),
            resources=ProfileResources(cpus=cpus, memory=memory),
            env=dict(env or {}),
            ports=list(ports),
            skills=skills,
        ),
        network=ProfileNetwork(extra_allow=list(extra_allow)),
        launch=ProfileLaunch(
            build_if_missing=build_if_missing,
            open_client=open_client,
            workspace_link=workspace_link,
        ),
        server=ProfileServer(port=server_port, credential_ref=credential_ref),
    )


def make_service(
    tmp_path: Path,
    client: LaunchClient | None,
    *,
    library: LibraryService | None = None,
    opener: Callable[[str], object] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    terminal_opener: Callable[[str, TerminalSession], TerminalWindow] | None = None,
    registry_releases: Any = None,
    default_resources: DefaultResources | None = None,
) -> tuple[LaunchService, OperationEngine, ProfileService, ProfileStore]:
    engine = make_engine(tmp_path)
    store = ProfileStore(tmp_path / "data")
    settings = SettingsStore(tmp_path / "profile-settings.json")
    if default_resources is not None:
        settings.update(lambda data: setattr(data, "default_resources", default_resources))
    profiles = ProfileService(
        store=store,
        settings=settings,
        client=client.as_api() if client is not None else None,
        credentials=None,
    )
    service = LaunchService(
        profiles=profiles,
        client=client.as_api() if client is not None else None,
        engine=engine,
        library=library if library is not None else make_library(tmp_path),
        opener=opener if opener is not None else (lambda _url: True),
        transport=transport,
        terminal_opener=terminal_opener,
        registry_releases=registry_releases,
        settings=settings,
    )
    return service, engine, profiles, store


def mock_transport(
    *,
    root: int | None = 200,
    api: int | None = 401,
    password: str | None = None,
    accept_any_basic: bool = True,
    fail_root: bool = False,
) -> httpx.MockTransport:
    """Подмена HTTP: корень и /api/config отвечают заданными кодами или обрывом."""

    def handler(request: httpx.Request) -> httpx.Response:
        if fail_root:
            raise httpx.ConnectError("connection refused", request=request)
        if request.url.path == "/api/config":
            auth = request.headers.get("authorization")
            if auth is None:
                return httpx.Response(401 if api is None else api)
            if accept_any_basic and auth.startswith("Basic "):
                try:
                    decoded = base64.b64decode(auth[6:]).decode("utf-8")
                except (ValueError, UnicodeDecodeError):
                    decoded = ""
                if decoded.startswith("opencode:"):
                    return httpx.Response(200)
            if password is not None:
                expected = "Basic " + base64.b64encode(f"opencode:{password}".encode()).decode(
                    "ascii"
                )
                if auth == expected:
                    return httpx.Response(200)
            return httpx.Response(401)
        return httpx.Response(200 if root is None else root)

    return httpx.MockTransport(handler)
