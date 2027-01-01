"""Настройки приложения: чтение и частичное обновление (FR-APP-02, раздел 5.4).

Обновление проверяется и пишется атомарно через `SettingsStore.update`; порт
применяется при следующем запуске.
"""

from __future__ import annotations

from typing import Literal, cast

from fastapi import APIRouter
from pydantic import Field, JsonValue, ValidationError

from sbx_studio.api.deps import StateDep
from sbx_studio.api.errors import bad_request
from sbx_studio.shared.models import CamelModel
from sbx_studio.shared.problems import Issue
from sbx_studio.store.settings import LibraryRef, LoggingSettings, Settings, ShellSettings

router = APIRouter(prefix="/api/v1/settings", tags=["settings"])


class SettingsPatch(CamelModel):
    """Частичное обновление настроек; неизвестные поля отклоняются."""

    language: Literal["auto", "ru", "en"] | None = None
    theme: Literal["system", "light", "dark"] | None = None
    accent: Literal["blue", "teal", "plum", "graphite"] | None = None
    libraries: list[LibraryRef] | None = None
    current_library: str | None = None
    workspaces_root: str | None = None
    server_port: int | None = Field(default=None, ge=0, le=65535)
    logging: LoggingSettings | None = None
    shell: ShellSettings | None = None
    # Автозапуск демона sbx при старте ядра (FR-DIA-07): действует со следующего запуска.
    daemon_auto_start: bool | None = None
    # Системные уведомления о входящих разрешениях (FR-NET-08, T-3.2.1).
    approval_system_notifications: bool | None = None
    hidden_hosts: list[str] | None = None
    # Внутренние адреса в обход прокси для запросов приложения (T-3.14.17).
    proxy_bypass: list[str] | None = None
    advanced_mode: bool | None = None
    # Упрощённый режим интерфейса (FR-APP-08): применяется сразу.
    simple_interface: bool | None = None
    # Место хранения пароля сервера агента (FR-PRF-06): общая для всех профилей;
    # уже сохранённые пароли переносятся при первом обращении к ним.
    server_password_store: Literal["keyring", "memory", "file"] | None = None
    demo: bool | None = None
    onboarding: dict[str, JsonValue] | None = None


@router.get("", response_model=Settings)
def read_settings(state: StateDep) -> Settings:
    """Текущие настройки; имена полей — camelCase."""
    return cast(Settings, state.settings.data)


@router.patch("", response_model=Settings)
def update_settings(patch: SettingsPatch, state: StateDep) -> Settings:
    """Частичное обновление: проверка и запись атомарны, файл не портится при ошибке."""
    changes = patch.model_dump(exclude_unset=True)
    try:
        return cast(Settings, state.settings.update(lambda draft: _apply(draft, changes)))
    except ValidationError as error:
        raise bad_request(
            "settings.invalid",
            technical="settings update failed validation",
            details=_details(error),
        ) from error


def _apply(draft: Settings, changes: dict[str, JsonValue]) -> None:
    # Присваивание проверяется Pydantic (validate_assignment у Settings).
    for name, value in changes.items():
        setattr(draft, name, value)


def _details(error: ValidationError) -> list[Issue]:
    return [
        Issue(
            key=".".join(str(part) for part in item["loc"]),
            code="settings.invalid_field",
            params={"message": item["msg"]},
        )
        for item in error.errors()
    ]
