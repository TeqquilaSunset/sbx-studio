"""Модели файлов библиотеки: манифест, сетевая группа, провайдер, образ, хранилище.

Модель данных — разделы 5.2 и 5.9. Поля в JSON и YAML — camelCase (CamelModel),
неизвестные поля запрещены. JSON-схемы в `schemas/` генерируются из этих моделей
утилитой `tools/gen_schemas.py` (раздел 10.7.1).
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import Field, model_validator

from sbx_studio.shared.models import CamelModel

# Версия схемы библиотеки; при изменении структуры приложение переносит файлы само (5.2, п.2).
type SchemaVersion = Literal[1]

# Имя образа — имя файла: буквы, цифры, дефисы, длина 2-41 (5.2.5).
IMAGE_NAME_PATTERN = r"^[a-zA-Z0-9-]{2,41}$"

# Версия образа — тег шаблона, MAJOR.MINOR.PATCH (5.2.5).
IMAGE_VERSION_PATTERN = r"^\d+\.\d+\.\d+$"

# Служба на хосте — запись вида `localhost:1234`, порт 1-65535 (5.2.3, 5.2.5).
HOST_SERVICE_PATTERN = (
    r"^localhost:([1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])$"
)

SchemaVersionField = Annotated[
    SchemaVersion, Field(default=1, alias="schema", serialization_alias="schema")
]


class LibraryManifest(CamelModel):
    """Манифест `library.yaml` (5.2.1)."""

    schema_version: SchemaVersionField
    title: str = Field(min_length=1, max_length=120)


class NetworkGroup(CamelModel):
    """Сетевая группа `groups/<имя>.yaml` (5.2.2)."""

    schema_version: SchemaVersionField
    title: str = Field(min_length=1, max_length=120)
    comment: str | None = Field(default=None, max_length=500)
    hosts: list[str] = Field(min_length=1)
    probe: str | None = None


class AuthSecret(CamelModel):
    """Ссылка на ключ провайдера: домен и имя переменной; значение не хранится (5.2.3)."""

    host: str | None = None
    env: str | None = None

    @model_validator(mode="after")
    def _references_something(self) -> AuthSecret:
        # Пустой блок ничего не значил бы, а ошибку в файле заметили бы только при запуске.
        if self.host is None and self.env is None:
            raise ValueError("auth.secret needs host or env")
        return self


class ProviderAuth(CamelModel):
    """Блок `auth` провайдера (5.2.3)."""

    secret: AuthSecret | None = None
    header: str | None = None


class ProviderNetwork(CamelModel):
    """Сеть, нужная провайдеру: группы и службы на хосте (5.2.3)."""

    groups: list[str] = Field(default_factory=list)
    host_services: list[Annotated[str, Field(pattern=HOST_SERVICE_PATTERN)]] = Field(
        default_factory=list
    )


class ProviderModel(CamelModel):
    """Модель провайдера (5.2.3)."""

    id: str = Field(min_length=1)
    title: str | None = None
    context: int | None = Field(default=None, ge=1)
    output: int | None = Field(default=None, ge=1)


class OpencodeAgentOptions(CamelModel):
    """Параметры провайдера для агента OpenCode (5.2.3)."""

    name: str | None = None
    npm: str | None = None


class ProviderAgent(CamelModel):
    """Блок `agent` провайдера; пока известен только OpenCode (5.2.3)."""

    opencode: OpencodeAgentOptions | None = None


class Provider(CamelModel):
    """Провайдер моделей `providers/<имя>.yaml` (5.2.3)."""

    schema_version: SchemaVersionField
    title: str = Field(min_length=1, max_length=120)
    endpoint: str = Field(min_length=1)
    local: bool = False
    auth: ProviderAuth = Field(default_factory=ProviderAuth)
    network: ProviderNetwork = Field(default_factory=ProviderNetwork)
    certificates: list[str] = Field(default_factory=list)
    models: list[ProviderModel] = Field(default_factory=list)
    default_model: str | None = None
    agent: ProviderAgent | None = None


class ImageAgent(CamelModel):
    """Агент образа: `opencode` или `shell` (5.2.5, 5.2.8)."""

    kind: Literal["opencode", "shell"]
    release: str | None = None


class ImageNetwork(CamelModel):
    """Сеть образа: группы, отдельные хосты, запреты, службы хоста (5.2.5)."""

    groups: list[str] = Field(default_factory=list)
    allow: list[str] = Field(default_factory=list)
    deny: list[str] = Field(default_factory=list)
    host_services: list[Annotated[str, Field(pattern=HOST_SERVICE_PATTERN)]] = Field(
        default_factory=list
    )


class ImageServer(CamelModel):
    """Сервер агента образа (5.2.5); значения по умолчанию — автозапуск, порт 4096."""

    autostart: bool = True
    port: int = Field(default=4096, ge=1, le=65535)


class ImageResources(CamelModel):
    """Рекомендуемые автором ресурсы песочницы (5.2.5).

    Поля и ограничения те же, что у `sandbox.resources` профиля (5.3):
    `cpus` — целое ≥ 1, `memory` — строка вида `2g`; пустой блок не значил бы
    ничего, поэтому оба пустых поля — ошибка проверки.
    """

    cpus: int | None = Field(default=None, ge=1)
    memory: str | None = None

    @model_validator(mode="after")
    def _needs_cpus_or_memory(self) -> ImageResources:
        if self.cpus is None and self.memory is None:
            raise ValueError("resources needs cpus or memory")
        return self


# Инструмент в образе — имя или запись `{имя: параметры}`; параметры проверяет каталог
# инструментов (5.2.5, 5.2.8), здесь они не раскрываются.
ToolEntry = str | dict[str, Any]


class ImageVolume(CamelModel):
    """Постоянный том образа (5.2.5): путь внутри песочницы, размер, права, tmpfs."""

    path: str
    size: str | None = None
    mode: str | None = None
    tmpfs: bool = False


class Image(CamelModel):
    """Образ `images/<имя>.yaml` (5.2.5)."""

    schema_version: SchemaVersionField
    title: str = Field(min_length=1, max_length=120)
    version: Annotated[str, Field(pattern=IMAGE_VERSION_PATTERN)]
    agent: ImageAgent
    tools: list[ToolEntry] = Field(default_factory=list)
    network: ImageNetwork = Field(default_factory=ImageNetwork)
    env: dict[str, str] = Field(default_factory=dict)
    certificates: list[str] = Field(default_factory=list)
    provider: str | None = None
    server: ImageServer = Field(default_factory=ImageServer)
    instructions: str | None = None
    volumes: list[ImageVolume] = Field(default_factory=list)
    resources: ImageResources | None = None

    @model_validator(mode="after")
    def _release_only_for_opencode(self) -> Image:
        # Закреплённый выпуск имеет смысл только для агента opencode (5.2.5).
        if self.agent.kind == "shell" and self.agent.release:
            raise ValueError("agent.release is only valid for agent.kind=opencode")
        return self


#: Папка данных агента OpenCode внутри песочницы (FR-SBX-17): образ, объявивший
#: постоянный том на этот путь, сохраняет историю и настройки агента между песочницами.
AGENT_DATA_VOLUME_PATH = "/home/agent/.local/share/opencode"


def image_persists_agent_data(image: Image) -> bool:
    """Объявляет ли образ постоянный том данных агента (FR-SBX-17).

    Том в оперативной памяти (`tmpfs`) данные между пересозданиями не
    сохраняет — он не считается.
    """
    return any(
        volume.path == AGENT_DATA_VOLUME_PATH and not volume.tmpfs for volume in image.volumes
    )


class StoreAuth(CamelModel):
    """Способ входа в хранилище; значение ключа не хранится (5.9)."""

    method: Literal["credentials", "anonymous"]
    username: str | None = None


class StoreFile(CamelModel):
    """Файловое хранилище (5.9)."""

    type: Literal["nexus-raw", "s3", "webdav", "http", "github-release"]
    repository: str


class Store(CamelModel):
    """Хранилище образов `stores/<id>.yaml` (5.9)."""

    schema_version: SchemaVersionField
    title: str = Field(min_length=1, max_length=120)
    kind: Literal["oci", "file"]
    endpoint: str = Field(min_length=1)
    namespace: str = Field(min_length=1)
    path_prefix: str | None = None
    auth: StoreAuth
    ca: str | None = None
    file: StoreFile | None = None

    @model_validator(mode="after")
    def _file_fields_match_kind(self) -> Store:
        # Блок `file` — только для файлового хранилища, и для него он обязателен (5.9).
        if self.kind == "file" and self.file is None:
            raise ValueError("file block is required for kind=file")
        if self.kind == "oci" and self.file is not None:
            raise ValueError("file block is only valid for kind=file")
        return self
