"""Экспорт профиля запуска в `sbxenv.yaml` (схема 1; FR-PRF-11, FR-ENVF-01).

Чистые функции без диска и CLI: `build_sbxenv` собирает документ по профилю и
образу, `sbxenv_yaml` печатает его через общее оформление YAML приложения,
`sbxenv_limitations` перечисляет, что файл не передаёт. Пароля сервера и правил
сети в документе нет по построению.
"""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field

from sbx_studio.distribution.operations import image_template_reference
from sbx_studio.launch.plan import launch_env, publish_specs
from sbx_studio.library.models import Image
from sbx_studio.library.yaml_io import NEW_FORMATTING, dump_bytes, new_map
from sbx_studio.profiles.models import Profile
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.text import Localized

#: Версия схемы файла `sbxenv.yaml` (строка по схеме sbx 0.57.0).
SBXENV_SCHEMA_VERSION = "1"


class SbxenvWorkspace(CamelModel):
    """Дополнительная рабочая папка в `sbxenv.yaml`."""

    path: str
    target: str | None = None
    read_only: bool | None = None


class SbxenvSandboxOptions(CamelModel):
    """Параметры песочницы: шаблон, ресурсы и политика загрузки."""

    template: str
    cpus: int | None = None
    memory: str | None = None
    pull_policy: Literal["never"] = "never"


class SbxenvPort(CamelModel):
    """Публикация порта песочницы на хосте."""

    sandbox: int
    host: int | None = None
    protocol: str | None = None
    host_ip: str | None = None


class SbxenvDocument(CamelModel):
    """Документ `sbxenv.yaml` схемы 1 в виде модели-словаря."""

    schema_version: str = SBXENV_SCHEMA_VERSION
    name: str
    agent: str
    workspace: str | None = None
    additional_workspaces: list[SbxenvWorkspace] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    sandbox_options: SbxenvSandboxOptions
    ports: list[SbxenvPort] = Field(default_factory=list)

    def to_mapping(self) -> dict[str, Any]:
        """Словарь для YAML в порядке и с необязательными полями схемы 1."""
        data: dict[str, Any] = {
            "schemaVersion": self.schema_version,
            "name": self.name,
            "agent": self.agent,
        }
        if self.workspace:
            data["workspace"] = self.workspace
        if self.additional_workspaces:
            data["additionalWorkspaces"] = [
                _workspace_mapping(item) for item in self.additional_workspaces
            ]
        data["env"] = dict(self.env)
        options: dict[str, Any] = {
            "template": self.sandbox_options.template,
            "pullPolicy": self.sandbox_options.pull_policy,
        }
        if self.sandbox_options.cpus is not None:
            options["cpus"] = self.sandbox_options.cpus
        if self.sandbox_options.memory is not None:
            options["memory"] = self.sandbox_options.memory
        data["sandboxOptions"] = options
        if self.ports:
            data["ports"] = [_port_mapping(item) for item in self.ports]
        return data


def _workspace_mapping(item: SbxenvWorkspace) -> dict[str, Any]:
    mapping: dict[str, Any] = {"path": item.path}
    if item.target:
        mapping["target"] = item.target
    if item.read_only:
        mapping["readOnly"] = True
    return mapping


def _port_mapping(item: SbxenvPort) -> dict[str, Any]:
    mapping: dict[str, Any] = {"sandbox": item.sandbox}
    if item.host is not None:
        mapping["host"] = item.host
    if item.protocol:
        mapping["protocol"] = item.protocol
    if item.host_ip:
        mapping["hostIP"] = item.host_ip
    return mapping


def build_sbxenv(profile: Profile, image: Image) -> SbxenvDocument:
    """Собирает документ `sbxenv.yaml` по профилю и образу библиотеки."""
    workspaces = profile.sandbox.workspaces
    version = profile.image_version or image.version
    ports: list[SbxenvPort] = []
    for spec in publish_specs(profile, image):
        _host_ip, host, sandbox = spec.rsplit(":", 2)
        ports.append(SbxenvPort(sandbox=int(sandbox), host=int(host)))
    return SbxenvDocument(
        schema_version=SBXENV_SCHEMA_VERSION,
        name=profile.sandbox.name or profile.image or profile.id,
        agent=image.agent.kind,
        workspace=workspaces.primary or None,
        additional_workspaces=[
            SbxenvWorkspace(
                path=item.path,
                target=item.target or None,
                read_only=True if item.read_only else None,
            )
            for item in workspaces.additional
        ],
        env=launch_env(profile),
        sandbox_options=SbxenvSandboxOptions(
            template=image_template_reference(profile.image, version),
            cpus=profile.sandbox.resources.cpus,
            memory=profile.sandbox.resources.memory or None,
            pull_policy="never",
        ),
        ports=ports,
    )


def sbxenv_yaml(document: SbxenvDocument) -> str:
    """Текст файла `sbxenv.yaml` в том же оформлении, что у остальных файлов."""
    node = new_map(document.to_mapping())
    return dump_bytes(node, NEW_FORMATTING).decode("utf-8")


def sbxenv_limitations(profile: Profile, image: Image) -> list[Localized]:
    """Что файл не передаёт из того, что применимо к профилю."""
    items: list[Localized] = []
    if profile.provider:
        items.append(Localized(code="profile.sbxenv.limit.provider"))
    if image.agent.kind == "opencode" and profile.sandbox.mode != "none":
        items.append(Localized(code="profile.sbxenv.limit.password"))
    network = image.network
    if (
        network.groups
        or network.allow
        or network.deny
        or network.host_services
        or image.tools
        or profile.provider
        or image.provider
    ):
        items.append(Localized(code="profile.sbxenv.limit.network_rules"))
    if profile.launch.build_if_missing:
        items.append(Localized(code="profile.sbxenv.limit.build"))
    launch = profile.launch
    opens_client = launch.open_client not in ("none",)
    if (
        (profile.sandbox.mode != "none" and opens_client)
        or (profile.sandbox.mode == "terminal")
        or launch.desktop_app is not None
        or (launch.workspace_link and bool(profile.sandbox.workspaces.primary))
    ):
        items.append(Localized(code="profile.sbxenv.limit.launch"))
    if publish_specs(profile, image):
        items.append(Localized(code="profile.sbxenv.limit.ports"))
    return items


__all__ = [
    "SBXENV_SCHEMA_VERSION",
    "SbxenvDocument",
    "SbxenvPort",
    "SbxenvSandboxOptions",
    "SbxenvWorkspace",
    "build_sbxenv",
    "sbxenv_limitations",
    "sbxenv_yaml",
]
