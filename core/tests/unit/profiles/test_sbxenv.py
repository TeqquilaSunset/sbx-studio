"""Экспорт профиля в `sbxenv.yaml`: соответствие полей, ограничения, вид YAML.

Пароля сервера и правил сети в файле нет по построению; `env` содержит
исключения прокси, `ports` — публикации профиля и порт сервера агента.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio.library.models import (
    Image,
    ImageAgent,
    ImageNetwork,
    ImageServer,
)
from sbx_studio.library.service import LibraryService
from sbx_studio.library.yaml_io import load_bytes, to_plain
from sbx_studio.profiles.models import (
    Profile,
    ProfileLaunch,
    ProfilePort,
    ProfileResources,
    ProfileSandbox,
    ProfileServer,
    ProfileWorkspace,
    ProfileWorkspaces,
)
from sbx_studio.profiles.sbxenv import (
    build_sbxenv,
    sbxenv_limitations,
    sbxenv_yaml,
)
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import SettingsStore

from .fakes import make_profile

MARKER = "SECRET-MARKER-sbxenv-0123456789"


def make_image(
    *,
    version: str = "1.2.3",
    kind: str = "opencode",
    groups: list[str] | None = None,
    port: int = 4096,
) -> Image:
    return Image(
        schema_version=1,
        title="OpenCode",
        version=version,
        agent=ImageAgent(kind=kind),  # type: ignore[arg-type]
        network=ImageNetwork(groups=groups or []),
        server=ImageServer(port=port),
    )


def make_full_profile(**overrides: object) -> Profile:
    data: dict[str, object] = {
        "id": "web",
        "title": "Web",
        "image": "opencode",
        "image_version": "2.0.0",
        "library": "lib-00000001",
        "sandbox": ProfileSandbox(
            name="web-sbx",
            mode="server",
            workspaces=ProfileWorkspaces(
                primary="C:/work/web",
                additional=[
                    ProfileWorkspace(
                        path="C:/work/libs",
                        target="/workspace/libs",
                        read_only=True,
                    ),
                    ProfileWorkspace(path="C:/work/data"),
                ],
            ),
            resources=ProfileResources(cpus=4, memory="8g"),
            env={"NODE_ENV": "test"},
            ports=[ProfilePort(sandbox=3000, host=3001)],
        ),
        "provider": "corp",
        "launch": ProfileLaunch(),
        "server": ProfileServer(port=4096, credential_ref="keyring", password=MARKER),
    }
    data.update(overrides)
    return Profile(**data)  # type: ignore[arg-type]


def test_full_profile_mapping_and_yaml_shape() -> None:
    profile = make_full_profile()
    image = make_image(groups=["opencode"])

    document = build_sbxenv(profile, image)
    text = sbxenv_yaml(document)

    mapping = document.to_mapping()
    assert mapping == {
        "schemaVersion": "1",
        "name": "web-sbx",
        "agent": "opencode",
        "workspace": "C:/work/web",
        "additionalWorkspaces": [
            {"path": "C:/work/libs", "target": "/workspace/libs", "readOnly": True},
            {"path": "C:/work/data"},
        ],
        "env": {
            "NODE_ENV": "test",
            "NO_PROXY": "localhost,127.0.0.1,::1,gateway.docker.internal,0.0.0.0",
            "no_proxy": "localhost,127.0.0.1,::1,gateway.docker.internal,0.0.0.0",
        },
        "sandboxOptions": {
            "template": "docker.io/library/opencode:2.0.0",
            "pullPolicy": "never",
            "cpus": 4,
            "memory": "8g",
        },
        "ports": [
            {"sandbox": 3000, "host": 3001},
            {"sandbox": 4096, "host": 4096},
        ],
    }
    # YAML — обычное оформление приложения: без null, в порядке ключей схемы.
    assert text.endswith("\n")
    assert "null" not in text
    positions = [
        text.index(key)
        for key in (
            "schemaVersion:",
            "name:",
            "agent:",
            "workspace:",
            "additionalWorkspaces:",
            "env:",
            "sandboxOptions:",
            "ports:",
        )
    ]
    assert positions == sorted(positions)
    assert "  - path: C:/work/libs\n" in text
    node, _formatting = load_bytes(text.encode("utf-8"))
    assert to_plain(node) == mapping
    # Пароля сервера и правил сети в файле нет.
    assert MARKER not in text
    assert "password" not in text.lower()
    assert "network" not in text.lower()


def test_defaults_template_resources_ports_and_name() -> None:
    profile = make_full_profile(
        id="only-id",
        title="",
        image="opencode",
        image_version=None,
        provider=None,
        sandbox=ProfileSandbox(
            name=None,
            mode="terminal",
            workspaces=ProfileWorkspaces(primary=None),
            resources=ProfileResources(),
            env={},
            ports=[ProfilePort(sandbox=4096, host=5000)],
        ),
    )
    # ProfileSandbox без валидатора: имя пусто — берётся имя образа.
    profile = profile.model_copy(
        update={
            "sandbox": profile.sandbox.model_copy(update={"name": None}),
            "image": "opencode",
        }
    )
    image = make_image(version="3.4.5", kind="shell")
    document = build_sbxenv(profile, image)
    mapping = document.to_mapping()

    assert mapping["name"] == "opencode"
    assert mapping["agent"] == "shell"
    assert "workspace" not in mapping
    assert "additionalWorkspaces" not in mapping
    assert mapping["sandboxOptions"] == {
        "template": "docker.io/library/opencode:3.4.5",
        "pullPolicy": "never",
    }
    # Порт сервера уже задан в публикациях профиля — второй не добавляется.
    assert mapping["ports"] == [{"sandbox": 4096, "host": 5000}]


def test_name_falls_back_to_id_when_image_empty() -> None:
    profile = make_full_profile(
        id="fallback",
        image="",
        image_version=None,
        sandbox=ProfileSandbox(name=None, mode="none"),
        provider=None,
    ).model_copy(update={"sandbox": ProfileSandbox(name=None, mode="none")})
    document = build_sbxenv(profile, make_image())
    assert document.name == "fallback"


def test_limitations_only_for_applicable_profile_parts() -> None:
    full = make_full_profile()
    codes = [item.code for item in sbxenv_limitations(full, make_image(groups=["opencode"]))]
    assert codes == [
        "profile.sbxenv.limit.provider",
        "profile.sbxenv.limit.password",
        "profile.sbxenv.limit.network_rules",
        "profile.sbxenv.limit.build",
        "profile.sbxenv.limit.launch",
        "profile.sbxenv.limit.ports",
    ]

    minimal = make_full_profile(
        image="opencode",
        provider=None,
        sandbox=ProfileSandbox(
            name="mini",
            mode="none",
            workspaces=ProfileWorkspaces(primary=None),
            ports=[],
        ),
        launch=ProfileLaunch(
            build_if_missing=False,
            open_client="none",
            workspace_link=False,
        ),
    )
    minimal_codes = [item.code for item in sbxenv_limitations(minimal, make_image(kind="shell"))]
    # Без провайдера, правил сети, сборки, действий и пароля остаётся только
    # проверка занятости публикуемого порта сервера.
    assert minimal_codes == ["profile.sbxenv.limit.ports"]


def test_terminal_mode_still_reports_password_and_launch() -> None:
    profile = make_full_profile(
        provider=None,
        sandbox=ProfileSandbox(name="term", mode="terminal"),
    )
    codes = [item.code for item in sbxenv_limitations(profile, make_image())]
    assert "profile.sbxenv.limit.password" in codes
    assert "profile.sbxenv.limit.launch" in codes
    assert "profile.sbxenv.limit.network_rules" not in codes


def test_service_sbxenv_resolves_image_and_reports_errors(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib")
    store = ProfileStore(tmp_path / "data")
    service = ProfileService(store=store, settings=settings, library=library)
    store.create(make_profile("demo", image="opencode", sandbox_name="sbx1"))

    result = service.sbxenv("demo")

    assert "template: docker.io/library/opencode:0.1.0" in result.yaml
    assert result.yaml.endswith("\n")
    assert {item.code for item in result.limitations} >= {
        "profile.sbxenv.limit.password",
        "profile.sbxenv.limit.ports",
    }
    assert MARKER not in result.yaml

    store.create(make_profile("missing-image", image="nope"))
    with pytest.raises(CodeError) as image_error:
        service.sbxenv("missing-image")
    assert image_error.value.body.code == "render.image_not_found"
    assert image_error.value.body.params["name"] == "nope"

    with pytest.raises(CodeError) as not_found:
        service.sbxenv("absent")
    assert not_found.value.body.code == "profile.not_found"

    with pytest.raises(CodeError) as invalid_id:
        service.sbxenv("Bad_ID")
    assert invalid_id.value.body.code == "profile.id_invalid"


def test_service_sbxenv_falls_back_to_current_library(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "lib")
    store = ProfileStore(tmp_path / "data")
    service = ProfileService(store=store, settings=settings, library=library)
    store.create(
        make_profile("demo", image="opencode").model_copy(update={"library": "lib-deadbeef"})
    )

    result = service.sbxenv("demo")

    assert "docker.io/library/opencode:0.1.0" in result.yaml


def test_service_sbxenv_without_current_library(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    store = ProfileStore(tmp_path / "data")
    service = ProfileService(store=store, settings=settings, library=library)
    store.create(make_profile("demo", image="opencode"))

    with pytest.raises(CodeError) as error:
        service.sbxenv("demo")

    assert error.value.body.code == "library.no_current"
