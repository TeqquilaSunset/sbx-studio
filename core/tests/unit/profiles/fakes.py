"""Заглушки тестов профилей: клиент sbx, хранилище учётных данных, профиль."""

from __future__ import annotations

from typing import Any, cast

from sbx_studio.platform.credentials import CredentialStore
from sbx_studio.profiles.models import (
    CredentialRef,
    Profile,
    ProfileLaunch,
    ProfileSandbox,
    ProfileServer,
    ProfileWorkspaces,
)
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import PortMapping, SandboxSummary


class FakeCredentials:
    """Хранилище учётных данных в памяти с переключателем доступности."""

    def __init__(self, *, available: bool = True) -> None:
        self.available_flag = available
        self.data: dict[str, str] = {}
        self.calls: list[tuple[str, str]] = []

    def available(self) -> bool:
        return self.available_flag

    def get(self, key: str) -> str | None:
        self.calls.append(("get", key))
        return self.data.get(key)

    def set(self, key: str, value: str) -> None:
        self.calls.append(("set", key))
        self.data[key] = value

    def delete(self, key: str) -> None:
        self.calls.append(("delete", key))
        self.data.pop(key, None)

    def as_store(self) -> CredentialStore:
        return cast(CredentialStore, self)


class StubSbx:
    """Клиент sbx-заглушка: списки песочниц и портов в памяти."""

    def __init__(
        self,
        sandboxes: list[SandboxSummary] | None = None,
        ports: dict[str, list[PortMapping]] | None = None,
    ) -> None:
        self.sandboxes = sandboxes or []
        self.ports = ports or {}
        self.list_sandboxes_calls = 0
        self.list_ports_calls: list[str] = []
        self.list_error: Exception | None = None
        self.ports_error: Exception | None = None

    def list_sandboxes(self, *, on_output: Any = None) -> list[SandboxSummary]:
        del on_output
        self.list_sandboxes_calls += 1
        if self.list_error is not None:
            raise self.list_error
        return list(self.sandboxes)

    def list_ports(self, name: str, *, on_output: Any = None) -> list[PortMapping]:
        del on_output
        self.list_ports_calls.append(name)
        if self.ports_error is not None:
            raise self.ports_error
        return list(self.ports.get(name, []))

    def cancel_active(self) -> int:
        return 0

    def as_api(self) -> SbxApi:
        return cast(SbxApi, self)


def summary(
    name: str = "sbx1", *, status: str = "running", agent: str = "opencode"
) -> SandboxSummary:
    return SandboxSummary(name=name, id=f"id-{name}", agent=agent, status=status)


def port(*, host: int = 8080, sandbox: int = 4096, inactive: bool = False) -> PortMapping:
    return PortMapping(
        host_ip="127.0.0.1",
        host_port=host,
        sandbox_port=sandbox,
        protocol="tcp4",
        inactive=inactive,
    )


def make_profile(
    profile_id: str = "demo",
    *,
    image: str = "opencode",
    sandbox_name: str | None = None,
    server_port: int | None = 4096,
    credential_ref: CredentialRef | None = None,
    password: str | None = None,
) -> Profile:
    """Профиль по умолчанию без устаревшего поля; `credential_ref` — файл
    прежней версии, где место пароля выбиралось в профиле."""
    return Profile(
        id=profile_id,
        title=f"Profile {profile_id}",
        library="lib-00000001",
        image=image,
        sandbox=ProfileSandbox(
            name=sandbox_name or image,
            workspaces=ProfileWorkspaces(primary="C:/work/demo"),
        ),
        launch=ProfileLaunch(),
        server=ProfileServer(
            port=server_port,
            credential_ref=credential_ref,
            password=password,
        ),
    )
