"""Модели профиля запуска (раздел 5.3): поля в коде snake_case, в JSON и YAML camelCase.

Профиль машинно-локальный: файл `profiles/<id>.yaml` в каталоге данных хранит
пути этой машины. Неизвестные поля запрещены (CamelModel); значения по умолчанию
взяты из таблицы 5.3. Значение пароля сервера (`server.password`) в ответы API не
попадает: оно сериализуется только в файл профиля, когда файл — место хранения
пароля по настройке приложения.
"""

from __future__ import annotations

import re
import warnings
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, Field, model_validator

from sbx_studio.library.validate import check_host_entry
from sbx_studio.shared.models import CamelModel, UtcDateTime
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

#: Идентификатор профиля: имя файла без расширения, 2-63 символа.
PROFILE_ID_PATTERN = r"^[a-z0-9][a-z0-9-]{1,62}$"
PROFILE_ID_RE = re.compile(PROFILE_ID_PATTERN)

type SandboxMode = Literal["server", "terminal", "none"]
type SkillsMode = Literal["off", "readonly", "readwrite"]
type OpenClient = Literal["browser", "desktop_app", "desktopApp", "embedded", "terminal", "none"]
type CredentialRef = Literal["keyring", "memory", "file"]
type PasswordSource = Literal["keyring", "memory", "file"]


class ProfileWorkspace(CamelModel):
    """Дополнительная папка песочницы и её путь внутри песочницы."""

    path: str
    target: str | None = None
    read_only: bool = False


class ProfileWorkspaces(CamelModel):
    """Рабочие папки профиля: основная и дополнительные."""

    primary: str | None = None
    additional: list[ProfileWorkspace] = Field(default_factory=list)


class ProfileResources(CamelModel):
    """Ресурсы песочницы; `None` — значения по умолчанию `sbx`.

    Порядок источников при запуске (T-3.14.13): профиль → ресурсы образа →
    настройка приложения `defaultResources` → умолчание `sbx`; каждое поле
    выбирается независимо (`launch.plan.effective_resources`).
    """

    cpus: int | None = Field(default=None, ge=1)
    memory: str | None = None


def _check_extra_allow_host(value: str) -> str:
    """Хост дополнительного разрешения: правила записи хостов библиотеки (FR-PRF-15).

    Запись не нормализуется: допустимы точный домен, `*.domain`, `**.domain`,
    IP, CIDR и `хост:порт`; схема, путь, пробелы, верхний регистр и звёздочка
    не в начале — ошибка проверки профиля.
    """
    rule = check_host_entry(value)
    if rule is not None:
        raise ValueError(f"invalid host {value!r}: {rule[0]}")
    return value


ExtraAllowHost = Annotated[str, AfterValidator(_check_extra_allow_host)]


class ProfileNetwork(CamelModel):
    """Сеть профиля: дополнительные разрешения, выданные с «запомнить» (5.3).

    `extraAllow` — хосты, которые профиль разрешает при каждом запуске
    (правило песочницы действует до её пересоздания, а профиль выдаёт его
    снова). Список может быть пустым; существующие профили без блока читаются
    как пустой список.
    """

    extra_allow: list[ExtraAllowHost] = Field(default_factory=list)


class ProfilePort(CamelModel):
    """Публикация порта песочницы на `127.0.0.1`."""

    sandbox: int = Field(ge=1, le=65535)
    host: int = Field(ge=1, le=65535)


class ProfileSandbox(CamelModel):
    """Параметры песочницы профиля."""

    name: str | None = None
    mode: SandboxMode = "server"
    workspaces: ProfileWorkspaces = Field(default_factory=ProfileWorkspaces)
    resources: ProfileResources = Field(default_factory=ProfileResources)
    env: dict[str, str] = Field(default_factory=dict)
    ports: list[ProfilePort] = Field(default_factory=list)
    skills: SkillsMode | None = None
    clone: bool = False
    ephemeral: bool = False


class ProfileDesktopApp(CamelModel):
    """Шаблон запуска клиента OpenCode Desktop."""

    exe: str = ""
    args: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)


class ProfileLaunch(CamelModel):
    """Действия после запуска песочницы."""

    build_if_missing: bool = True
    open_client: OpenClient = "browser"
    desktop_app: ProfileDesktopApp | None = None
    workspace_link: bool = True


class ProfileServer(CamelModel):
    """Сервер агента: порт и — при хранении в файле профиля — пароль.

    Место хранения пароля — настройка приложения `serverPasswordStore`,
    общая для всех профилей (FR-PRF-06). Оба поля в ответы и дампы модели не
    попадают (`exclude=True`); хранилище профилей читает их напрямую: пароль
    пишет в файл только когда файл — место хранения, `credentialRef` — только
    пока он остался в файле прежней версии.
    """

    port: int | None = Field(default=None, ge=1, le=65535)
    password: str | None = Field(default=None, exclude=True, repr=False)
    # Устаревшее поле файлов прежних версий: место хранения выбиралось в самом
    # профиле. Читается, чтобы перенести уже сохранённый пароль (T-3.11.14).
    credential_ref: CredentialRef | None = Field(default=None, exclude=True, repr=False)


class ProfileLibraryRef(CamelModel):
    """Ссылка на библиотеку в файле экспорта профиля: идентификатор и имя."""

    id: str
    name: str


# Поле schema перекрывает устаревший метод BaseModel.schema: предупреждение Pydantic подавляется.
with warnings.catch_warnings():
    warnings.filterwarnings("ignore", message='Field name "schema"')

    class ProfileRequest(CamelModel):
        """Тело POST/PUT: поля профиля без служебных `createdAt`/`updatedAt`.

        Идентификатор проверяет служба: пустой даёт `profile.id_invalid` с
        причиной `required`, неверный формат — тот же код с параметром `id`.
        """

        schema: int = Field(default=1, ge=1)  # type: ignore[assignment]
        id: str = ""
        title: str = ""
        library: str | None = None
        image: str = ""
        image_version: str | None = None
        sandbox: ProfileSandbox = Field(default_factory=ProfileSandbox)
        network: ProfileNetwork = Field(default_factory=ProfileNetwork)
        provider: str | None = None
        launch: ProfileLaunch = Field(default_factory=ProfileLaunch)
        server: ProfileServer = Field(default_factory=ProfileServer)
        autostart: bool = False

        @model_validator(mode="after")
        def _fill_defaults(self) -> Self:
            if not self.title and self.id:
                self.title = self.id
            if not self.sandbox.name and self.image:
                self.sandbox.name = self.image
            return self

    class Profile(ProfileRequest):
        """Профиль запуска `profiles/<id>.yaml` (5.3)."""

        id: str = Field(default="", pattern=PROFILE_ID_PATTERN)
        created_at: UtcDateTime | None = None
        updated_at: UtcDateTime | None = None


class SandboxState(CamelModel):
    """Живое состояние песочницы профиля из `sbx ls`."""

    name: str
    state: str
    agent: str


class ProfileView(CamelModel):
    """Профиль и его живые факты: состояние песочницы и адрес сервера."""

    profile: Profile
    sandbox: SandboxState | None = None
    address: str | None = None


class UnreadableProfileFile(CamelModel):
    """Файл профиля, который не удалось прочитать: имя файла и код ошибки."""

    file: str
    code: str


class ProfileList(CamelModel):
    """Список профилей с живыми фактами и перечнем нечитаемых файлов."""

    profiles: list[ProfileView] = Field(default_factory=list)
    unreadable_files: list[UnreadableProfileFile] = Field(default_factory=list)


# Поле schema перекрывает устаревший метод BaseModel.schema: предупреждение Pydantic подавляется.
with warnings.catch_warnings():
    warnings.filterwarnings("ignore", message='Field name "schema"')

    class ProfileExport(CamelModel):
        """Файл экспорта профиля `<id>.sbxprofile.json` (FR-PRF-12).

        Пароль сервера в файл не входит: `ProfileServer.password` исключён из
        сериализации; при импорте значение поля не принимается.
        """

        schema: int = Field(default=1, ge=1)  # type: ignore[assignment]
        exported_at: UtcDateTime
        app_version: str
        library: ProfileLibraryRef | None = None
        profile: ProfileRequest


class ProfileImportResult(CamelModel):
    """Итог импорта профиля из файла: профиль с живыми фактами и предупреждения."""

    view: ProfileView
    warnings: list[Localized] = Field(default_factory=list)


class SbxenvExport(CamelModel):
    """Итог экспорта профиля в `sbxenv.yaml`: текст файла и перечень ограничений."""

    yaml: str
    limitations: list[Localized] = Field(default_factory=list)


class PasswordInfo(CamelModel):
    """Итог генерации или замены пароля сервера (без значения)."""

    source: PasswordSource
    generated: bool
    warning: Localized | None = None


class PasswordValue(CamelModel):
    """Значение пароля сервера для показа и копирования."""

    value: str
    source: PasswordSource


def validate_profile_id(value: str) -> str:
    """Проверяет формат идентификатора профиля; ошибка - кодированная `profile.id_invalid`."""
    if PROFILE_ID_RE.fullmatch(value) is None:
        raise CodeError(ErrorBody(code="profile.id_invalid", params={"id": value}))
    return value


def require_profile_id(value: str) -> str:
    """Как `validate_profile_id`, но пустой идентификатор даёт причину `required`."""
    if not value:
        raise CodeError(
            ErrorBody(
                code="profile.id_invalid",
                params={"id": value, "reason": "required"},
                technical="profile id is required",
            )
        )
    return validate_profile_id(value)


__all__ = [
    "PROFILE_ID_PATTERN",
    "PROFILE_ID_RE",
    "CredentialRef",
    "ExtraAllowHost",
    "OpenClient",
    "PasswordInfo",
    "PasswordSource",
    "PasswordValue",
    "Profile",
    "ProfileDesktopApp",
    "ProfileExport",
    "ProfileImportResult",
    "ProfileLaunch",
    "ProfileLibraryRef",
    "ProfileList",
    "ProfileNetwork",
    "ProfilePort",
    "ProfileRequest",
    "ProfileResources",
    "ProfileSandbox",
    "ProfileServer",
    "ProfileView",
    "ProfileWorkspace",
    "ProfileWorkspaces",
    "SandboxMode",
    "SandboxState",
    "SbxenvExport",
    "SkillsMode",
    "UnreadableProfileFile",
    "require_profile_id",
    "validate_profile_id",
]
