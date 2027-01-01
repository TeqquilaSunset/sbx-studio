"""Дополнительные разрешения профиля и ресурсы по умолчанию при запуске.

T-3.14.14 (FR-PRF-15): хосты `network.extraAllow` профиля попадают в план
правил запуска и выдаются при каждом запуске — в том числе после пересоздания
песочницы. T-3.14.13 (FR-REG-13): ресурсы создания берутся по цепочке
профиль → образ → настройка приложения → умолчание `sbx`.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from sbx_studio.launch.plan import effective_resources
from sbx_studio.library.models import Image
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.models import OperationStatus
from sbx_studio.store.settings import DefaultResources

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


def _set_image_resources(
    library: LibraryService, *, cpus: int | None = None, memory: str | None = None
) -> None:
    """Записывает рекомендуемые ресурсы в образ `opencode` тестовой библиотеки."""
    bound = library.current()
    document = bound.read_document("image", "opencode")
    data: dict[str, Any] = document.model.model_dump(mode="json", by_alias=True)
    data["resources"] = {
        key: value for key, value in {"cpus": cpus, "memory": memory}.items() if value is not None
    }
    bound.write_document("image", "opencode", data, document.hash)


async def _run_launch(
    tmp_path: Path,
    *,
    cpus: int | None = None,
    memory: str | None = None,
    image_resources: tuple[int | None, str | None] | None = None,
    default_resources: DefaultResources | None = None,
) -> tuple[dict[str, Any], LaunchClient]:
    client = LaunchClient()
    client.templates = [template()]
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    library = make_library(tmp_path)
    if image_resources is not None:
        _set_image_resources(library, cpus=image_resources[0], memory=image_resources[1])
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=library,
        transport=mock_transport(api=401),
        default_resources=default_resources,
    )
    store.create(make_profile(name="opencode-sbx", cpus=cpus, memory=memory))
    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED, done.error
    assert len(client.create_calls) == 1
    return client.create_calls[0], client


async def test_profile_extra_allow_is_granted_on_each_launch_and_recreate(
    tmp_path: Path,
) -> None:
    client = LaunchClient()
    client.templates = [template()]
    client.grant_all("opencode-sbx", EXPECTED_HOSTS)
    library = make_library(tmp_path)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=library,
        transport=mock_transport(api=401),
    )
    store.create(make_profile(name="opencode-sbx", extra_allow=["api.example.com:443"]))

    first = service.submit("demo")
    done = await engine.wait_terminal(first.id)
    assert done.status is OperationStatus.SUCCEEDED, done.error
    assert client.policy_allow_calls == [(["api.example.com:443"], "opencode-sbx")]

    # Пересоздание: песочницы нет, её локальных правил тоже (правила удаляются
    # вместе с песочницей) — профиль должен выдать хост снова.
    client.infos.pop("opencode-sbx")
    client.summaries.pop("opencode-sbx")
    client.rules = []
    client.policy_allow_calls.clear()

    second = service.submit("demo")
    done = await engine.wait_terminal(second.id)
    assert done.status is OperationStatus.SUCCEEDED, done.error
    assert client.policy_allow_calls == [([*EXPECTED_HOSTS, "api.example.com:443"], "opencode-sbx")]


async def test_profile_extra_allow_deduplicates_image_hosts(tmp_path: Path) -> None:
    client = LaunchClient()
    client.templates = [template()]
    # Хосты образа не выданы заранее: в план попадут и они, и дополнительные
    library = make_library(tmp_path)
    service, engine, _profiles, store = make_service(
        tmp_path,
        client,
        library=library,
        transport=mock_transport(api=401),
    )
    store.create(
        make_profile(
            name="opencode-sbx",
            extra_allow=["models.dev:443", "api.example.com:443"],
        )
    )

    op = service.submit("demo")
    done = await engine.wait_terminal(op.id)
    assert done.status is OperationStatus.SUCCEEDED, done.error
    assert len(client.policy_allow_calls) == 1
    hosts = client.policy_allow_calls[0][0]
    assert hosts.count("models.dev:443") == 1
    assert hosts.count("api.example.com:443") == 1
    assert sorted(hosts) == sorted([*EXPECTED_HOSTS, "api.example.com:443"])


def test_effective_resources_order_per_field() -> None:
    image = Image.model_validate(
        {
            "schema": 1,
            "title": "App",
            "version": "1.0.0",
            "agent": {"kind": "shell"},
            "resources": {"cpus": 2, "memory": "4g"},
        }
    )
    defaults = DefaultResources(cpus=3, memory="6g")

    def profile(cpus: int | None, memory: str | None) -> Any:
        return make_profile(cpus=cpus, memory=memory)

    # Профиль перекрывает образ и настройку
    assert effective_resources(profile(1, "1g"), image, defaults) == (1, "1g")
    # Пустой профиль — рекомендация образа
    assert effective_resources(profile(None, None), image, defaults) == (2, "4g")
    # Частично заданный профиль добирает недостающее поле из образа
    assert effective_resources(profile(1, None), image, defaults) == (1, "4g")
    assert effective_resources(profile(None, "1g"), image, defaults) == (2, "1g")
    # Образ без ресурсов — настройка приложения, по каждому полю отдельно
    image_no_resources = Image.model_validate(
        {"schema": 1, "title": "App", "version": "1.0.0", "agent": {"kind": "shell"}}
    )
    assert effective_resources(profile(None, None), image_no_resources, defaults) == (3, "6g")
    assert effective_resources(profile(1, None), image_no_resources, defaults) == (1, "6g")
    assert effective_resources(profile(None, "1g"), image_no_resources, defaults) == (3, "1g")
    # Ничего не задано — умолчание sbx (флаги не передаются)
    assert effective_resources(profile(None, None), image_no_resources, None) == (None, None)
    partial_image = Image.model_validate(
        {
            "schema": 1,
            "title": "App",
            "version": "1.0.0",
            "agent": {"kind": "shell"},
            "resources": {"memory": "4g"},
        }
    )
    assert effective_resources(profile(None, None), partial_image, defaults) == (3, "4g")


async def test_launch_uses_image_resources_when_profile_is_empty(tmp_path: Path) -> None:
    created, _client = await _run_launch(tmp_path, image_resources=(2, "4g"))
    assert created["cpus"] == 2
    assert created["memory"] == "4g"


async def test_profile_resources_override_image_resources(tmp_path: Path) -> None:
    created, _client = await _run_launch(
        tmp_path,
        cpus=1,
        memory="1g",
        image_resources=(2, "4g"),
        default_resources=DefaultResources(cpus=3, memory="6g"),
    )
    assert created["cpus"] == 1
    assert created["memory"] == "1g"


async def test_launch_uses_partial_profile_and_image_chain(tmp_path: Path) -> None:
    created, _client = await _run_launch(
        tmp_path,
        cpus=1,
        image_resources=(2, "4g"),
    )
    assert created["cpus"] == 1
    assert created["memory"] == "4g"


async def test_launch_uses_settings_default_resources_when_image_is_empty(
    tmp_path: Path,
) -> None:
    created, _client = await _run_launch(
        tmp_path,
        default_resources=DefaultResources(cpus=3, memory="6g"),
    )
    assert created["cpus"] == 3
    assert created["memory"] == "6g"


async def test_launch_without_any_resources_omits_flags(tmp_path: Path) -> None:
    created, _client = await _run_launch(tmp_path)
    assert created["cpus"] is None
    assert created["memory"] is None


@pytest.mark.parametrize("memory", ["256m", "512m", "1g"])
def test_default_resources_accepts_memory_forms(memory: str) -> None:
    defaults = DefaultResources(memory=memory)
    assert defaults.memory == memory
