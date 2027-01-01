"""Чистые помощники запуска профиля: окружение, папки, порты и монтирования.

Здесь нет вызовов CLI и диска: функции превращают параметры профиля в
аргументы команд адаптера и разбирают строки ``mounts`` списка песочниц.
"""

from __future__ import annotations

import os
from collections.abc import Sequence

from sbx_studio.library.models import Image
from sbx_studio.profiles.models import Profile, ProfileWorkspace
from sbx_studio.sandboxes.environment import DEFAULT_NO_PROXY, with_proxy_exceptions
from sbx_studio.store.settings import DefaultResources

#: Адрес публикации портов на хосте — только петлевая привязка.
LOCAL_HOST = "127.0.0.1"


def launch_env(profile: Profile) -> dict[str, str]:
    """Переменные создания песочницы: профиль плюс NO_PROXY/no_proxy по умолчанию."""
    return with_proxy_exceptions(profile.sandbox.env)


def effective_resources(
    profile: Profile,
    image: Image,
    defaults: DefaultResources | None = None,
) -> tuple[int | None, str | None]:
    """Ресурсы создания песочницы: профиль → образ → настройка приложения → `sbx`.

    Явные ресурсы профиля перекрывают рекомендацию автора образа
    (`image.resources`, T-3.14.13), затем ресурсы по умолчанию из профиля
    компании (`settings.defaultResources`). Каждое поле выбирается независимо:
    частично заданные ресурсы добираются по той же цепочке. Оба `None` —
    умолчание `sbx` (флаги `--cpus` и `-m` не передаются).
    """
    image_resources = image.resources
    cpus = profile.sandbox.resources.cpus
    if cpus is None and image_resources is not None:
        cpus = image_resources.cpus
    if cpus is None and defaults is not None:
        cpus = defaults.cpus
    memory = profile.sandbox.resources.memory
    if memory is None and image_resources is not None:
        memory = image_resources.memory
    if memory is None and defaults is not None:
        memory = defaults.memory
    return cpus, memory


def workspace_spec(item: ProfileWorkspace) -> str:
    """Аргумент дополнительной папки: ``хост:путь[:ro]`` (без пути — ``хост[:ro]``)."""
    spec = item.path
    if item.target:
        spec += f":{item.target}"
    if item.read_only:
        spec += ":ro"
    return spec


def workspace_specs(profile: Profile) -> list[str]:
    """Рабочие папки для ``sbx create``: основная, затем дополнительные."""
    workspaces = profile.sandbox.workspaces
    specs: list[str] = []
    if workspaces.primary:
        specs.append(workspaces.primary)
    specs.extend(workspace_spec(item) for item in workspaces.additional)
    return specs


def workspace_folders(profile: Profile) -> list[str]:
    """Хостовые пути всех рабочих папок профиля для проверки существования."""
    workspaces = profile.sandbox.workspaces
    folders: list[str] = []
    if workspaces.primary:
        folders.append(workspaces.primary)
    folders.extend(item.path for item in workspaces.additional)
    return folders


def server_sandbox_port(profile: Profile, image: Image) -> int:
    """Порт сервера агента внутри песочницы: профиль или описание образа."""
    if profile.server.port is not None:
        return profile.server.port
    return image.server.port


def server_host_port(profile: Profile, image: Image) -> int:
    """Порт сервера на хосте: публикация профиля или тот же номер песочницы."""
    sandbox_port = server_sandbox_port(profile, image)
    for mapping in profile.sandbox.ports:
        if mapping.sandbox == sandbox_port:
            return mapping.host
    return sandbox_port


def publish_specs(profile: Profile, image: Image) -> list[str]:
    """Публикации портов на ``127.0.0.1``: порты профиля и порт сервера агента."""
    specs = [f"{LOCAL_HOST}:{item.host}:{item.sandbox}" for item in profile.sandbox.ports]
    server_port = server_sandbox_port(profile, image)
    if not any(item.sandbox == server_port for item in profile.sandbox.ports):
        specs.append(f"{LOCAL_HOST}:{server_port}:{server_port}")
    return specs


def server_address(profile: Profile, image: Image) -> str:
    """Адрес сервера агента на хосте для опроса и открытия клиента."""
    return f"http://{LOCAL_HOST}:{server_host_port(profile, image)}"


def _normalized_path(path: str) -> str:
    return os.path.normcase(os.path.normpath(path))


def mount_target_for(mounts: Sequence[str], host_path: str) -> str | None:
    """Путь внутри песочницы для хостовой папки по строкам ``mounts`` списка.

    Строка имеет вид ``хост:путь-в-песочнице`` (с суффиксом ``:ro`` для чтения);
    разделитель — последнее сочетание ``:/``, потому что хост-путь Windows сам
    содержит двоеточие.
    """
    wanted = _normalized_path(host_path)
    for entry in mounts:
        text = entry[:-3] if entry.endswith(":ro") else entry
        index = text.rfind(":/")
        if index <= 0:
            continue
        host = text[:index]
        target = text[index + 1 :]
        if target.startswith("/") and _normalized_path(host) == wanted:
            return target
    return None


__all__ = [
    "DEFAULT_NO_PROXY",
    "LOCAL_HOST",
    "effective_resources",
    "launch_env",
    "mount_target_for",
    "publish_specs",
    "server_address",
    "server_host_port",
    "server_sandbox_port",
    "workspace_folders",
    "workspace_spec",
    "workspace_specs",
]
