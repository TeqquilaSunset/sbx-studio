"""Ярлыки профилей запуска: создание, удаление и перечень (T-3.4.1, FR-PRF-09).

Ярлык ведёт на исполняемый файл оболочки с аргументами ``[*desktop_args,
"--launch-profile=<id>"]`` и кладётся на рабочий стол или в меню «Пуск →
Программы» текущего пользователя. Платформенная часть — ``platform.shortcuts``:
здесь только выбор каталога, имени файла и проверки.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Literal

from sbx_studio.platform import shortcuts as platform_shortcuts
from sbx_studio.profiles.models import require_profile_id
from sbx_studio.profiles.service import ProfileService
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import CodeError, ErrorBody

type ShortcutLocation = Literal["desktop", "start_menu"]

#: Каталог платформы для места ярлыка: меню «Пуск» — это «Программы».
_DIRECTORY_FOR_LOCATION: dict[ShortcutLocation, Literal["desktop", "programs"]] = {
    "desktop": "desktop",
    "start_menu": "programs",
}


class ShortcutInfo(CamelModel):
    """Ярлык профиля: место и путь файла."""

    location: ShortcutLocation
    path: str


class ShortcutCreateBody(CamelModel):
    """Тело создания ярлыка: место."""

    location: ShortcutLocation


# Тонкие обёртки над platform.shortcuts: служба зовёт их по имени модуля,
# поэтому подмена работает и в platform.shortcuts, и в этом модуле.
def create_shortcut(
    *,
    target: str,
    arguments: list[str],
    shortcut_path: Path,
    description: str,
    working_dir: str | None = None,
) -> None:
    platform_shortcuts.create_shortcut(
        target=target,
        arguments=arguments,
        shortcut_path=shortcut_path,
        description=description,
        working_dir=working_dir,
    )


def shortcut_locations() -> dict[Literal["desktop", "programs"], Path]:
    return platform_shortcuts.shortcut_locations()


def shortcut_filename(title: str) -> str:
    return platform_shortcuts.shortcut_filename(title)


def profiles_title_lookup(profiles: ProfileService) -> Callable[[str], str | None]:
    """Заголовок профиля по идентификатору; нет профиля — ``None``."""

    def lookup(profile_id: str) -> str | None:
        try:
            return profiles.require_profile(profile_id).title
        except CodeError:
            return None

    return lookup


class ShortcutService:
    """Ярлыки профилей на рабочем столе и в меню «Пуск»."""

    def __init__(
        self,
        desktop_executable: str | None,
        desktop_args: list[str],
        profile_title: Callable[[str], str | None],
    ) -> None:
        executable = desktop_executable.strip() if desktop_executable else ""
        self._desktop_executable = executable or None
        self._desktop_args = list(desktop_args)
        self._profile_title = profile_title

    def create(self, profile_id: str, location: ShortcutLocation) -> ShortcutInfo:
        """Создаёт ярлык профиля (или перезаписывает существующий)."""
        title = self._require_title(profile_id)
        executable = self._require_desktop_app()
        directory = shortcut_locations()[_DIRECTORY_FOR_LOCATION[location]]
        path = directory / shortcut_filename(title)
        create_shortcut(
            target=executable,
            arguments=[*self._desktop_args, f"--launch-profile={profile_id}"],
            shortcut_path=path,
            description=f"sbx-studio: {title}",
            working_dir=str(Path(executable).parent),
        )
        return ShortcutInfo(location=location, path=str(path))

    def delete(self, profile_id: str, location: ShortcutLocation) -> bool:
        """Удаляет ярлык профиля; ``True`` — файл существовал и удалён."""
        title = self._require_title(profile_id)
        directory = shortcut_locations()[_DIRECTORY_FOR_LOCATION[location]]
        path = directory / shortcut_filename(title)
        if not path.is_file():
            return False
        try:
            path.unlink()
        except OSError as error:
            raise CodeError(
                ErrorBody(
                    code="shortcut.create_failed",
                    technical=f"failed to delete shortcut: {error}",
                )
            ) from error
        return True

    def list(self, profile_id: str) -> list[ShortcutInfo]:
        """Существующие ярлыки профиля на рабочем столе и в меню «Пуск»."""
        title = self._require_title(profile_id)
        locations = shortcut_locations()
        filename = shortcut_filename(title)
        result: list[ShortcutInfo] = []
        for location in ("desktop", "start_menu"):
            path = locations[_DIRECTORY_FOR_LOCATION[location]] / filename
            if path.is_file():
                result.append(ShortcutInfo(location=location, path=str(path)))
        return result

    def _require_title(self, profile_id: str) -> str:
        require_profile_id(profile_id)
        title = self._profile_title(profile_id)
        if title is None:
            raise CodeError(ErrorBody(code="profile.not_found", params={"id": profile_id}))
        return title or profile_id

    def _require_desktop_app(self) -> str:
        if self._desktop_executable is None:
            raise CodeError(
                ErrorBody(
                    code="shortcut.requires_desktop_app",
                    hints=["shortcut.hint.desktop_app"],
                    technical="desktop executable is not known to the core",
                )
            )
        return self._desktop_executable


__all__ = [
    "ShortcutCreateBody",
    "ShortcutInfo",
    "ShortcutLocation",
    "ShortcutService",
    "create_shortcut",
    "profiles_title_lookup",
    "shortcut_filename",
    "shortcut_locations",
]
