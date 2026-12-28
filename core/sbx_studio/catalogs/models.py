"""Модели каталогов агентов и инструментов (4.5.3, 5.2.8, 10.7.6).

Запись каталога — описание для интерфейса (название, пояснение, схема параметров,
вид версии) плюс рецепт: строки Dockerfile, переменные, вклад в сеть, проверки
и абзац для инструкций агента. Рендер (модуль render) превращает запись в слой
образа; каталог только даёт ему исходные данные.

Условные обозначения в рецепте (шаблоны строк Dockerfile):
- `{<параметр>}` — параметр инструмента или неявный параметр: `version`
  (версия выбранного выпуска), `arch` (x64 или arm64), `port` (порт сервера
  агента), `channel` (линия версии для метаданных, например 10.0);
- `{asset:<идентификатор>}` — файл ассета, скачанный на хост: заменяется на
  `assets/<имя файла>`, где имя берётся из выпуска ассета с этим идентификатором.
Строки вида `${...}` (переменные оболочки) подстановками не считаются.
"""

from __future__ import annotations

from datetime import date
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import Field, JsonValue, PlainSerializer

from sbx_studio.shared.models import CamelModel


def _without_english_schema_texts(value: JsonValue) -> JsonValue:
    """Убирает английские подписи свойств схемы: они только для интерфейса.

    Хеш входа рендера (`render.json`) не должен меняться от перевода каталога,
    иначе после обновления все собранные образы показались бы изменёнными.
    """
    if isinstance(value, dict):
        return {
            key: _without_english_schema_texts(item)
            for key, item in value.items()
            if not (key.endswith("En") and isinstance(item, str))
        }
    if isinstance(value, list):
        return [_without_english_schema_texts(item) for item in value]
    return value


ToolParamsSchema = Annotated[
    dict[str, JsonValue],
    PlainSerializer(_without_english_schema_texts, return_type=dict[str, JsonValue]),
]


class DigestAlgorithm(StrEnum):
    """Хеш-алгоритм официального дистрибутива; берётся из источника выпуска."""

    SHA256 = "sha256"
    SHA512 = "sha512"


class AssetArch(StrEnum):
    """Архитектура дистрибутива; имя встречается в адресах и именах файлов."""

    X64 = "x64"
    ARM64 = "arm64"


class VersionKind(StrEnum):
    """Вид версии: откуда интерфейс берёт список и выбирает выпуск.

    - `none` — версии нет вовсе (агент shell);
    - `fixed` — версия закреплена в каталоге (python, node);
    - `release-table` — таблица выпусков из каталога (агент opencode);
    - `metadata` — живой список из метаданных поставщика, произвольное
      закрепление разрешено (dotnet; исходные запросы — пункт 4.13.1).
    """

    NONE = "none"
    FIXED = "fixed"
    RELEASE_TABLE = "release-table"
    METADATA = "metadata"


class AssetDigest(CamelModel):
    """Контрольная сумма ассета из официального источника."""

    algorithm: DigestAlgorithm = DigestAlgorithm.SHA256
    value: str


class RecipeAsset(CamelModel):
    """Ассет рецепта: официальный дистрибутив, скачиваемый на хост при рендере.

    `id` — логический идентификатор внутри выпуска (для `{asset:<id>}` в строках
    Dockerfile); `name` — имя файла официального выпуска, под ним ассет кладётся
    в каталог кита `assets/`; `size` — размер в байтах, если источник его публикует.
    """

    id: str
    name: str
    url: str
    digest: AssetDigest
    arch: AssetArch = AssetArch.X64
    size: int | None = None


class Release(CamelModel):
    """Выпуск с закреплёнными адресами и хешами (таблица выпусков)."""

    version: str
    released_at: date | None = None
    default: bool = False
    assets: list[RecipeAsset] = Field(default_factory=list)


class DockerfileLine(CamelModel):
    """Строка слоя Dockerfile с шаблоном подстановок; порядок в списке — порядок в файле.

    `user` — сменить ли пользователя перед строкой (`USER root`/`USER agent`);
    None — пользователя не менять.
    """

    user: Literal["root", "agent"] | None = None
    line: str


class RecipeCheck(CamelModel):
    """Сценарий проверки образа: команда и регулярное выражение на весь вывод.

    `{version}` и параметры в `command` и `expect` подставляются рендером до
    компиляции регулярного выражения; точка в подставленной версии совпадает
    и с точкой, поэтому экранирование не требуется.
    """

    id: str
    command: str
    expect: str


class NetworkContribution(CamelModel):
    """Вклад записи в сеть образа: домены для разрешений и порты записи."""

    domains: list[str] = Field(default_factory=list)
    ports: list[int] = Field(default_factory=list)


class Recipe(CamelModel):
    """Рецепт установки: как превратить запись в слой образа (4.5.3)."""

    dockerfile: list[DockerfileLine] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    network: NetworkContribution = Field(default_factory=NetworkContribution)
    checks: list[RecipeCheck] = Field(default_factory=list)
    instructions: str = ""

    def env_lines(self) -> list[str]:
        """Строки ENV в отсортированном порядке ключей (детерминированность, 10.8)."""
        return [f'ENV {key}="{self.env[key]}"' for key in sorted(self.env)]


class BaseTemplate(CamelModel):
    """Базовый шаблон образа: репозиторий и digest манифеста (пин содержимого)."""

    image: str
    digest: str

    def from_line(self) -> str:
        """Строка FROM с закреплением по digest."""
        return f"FROM {self.image}@{self.digest}"


class VersionSource(CamelModel):
    """Живой источник списка версий — метаданные выпусков поставщика (4.13.1).

    Шаблоны подставляются так же, как в строках Dockerfile: `{channel}` — линия
    версии из параметров (для dotnet это `10.0` от `sdk: 10.0.405`), `{arch}` —
    архитектура. `asset_id` — идентификатор ассета для `{asset:<id>}` в рецепте.
    """

    url: str
    asset_id: str
    asset_name: str
    digest_algorithm: DigestAlgorithm = DigestAlgorithm.SHA256


class AgentRecord(CamelModel):
    """Запись каталога агентов; английский текст — для английского интерфейса."""

    id: str
    title: str
    summary: str
    # Английские тексты — только для интерфейса: в сериализацию модели (хеш
    # входа рендера, `render.json`) не входят, иначе все образы стали бы устаревшими.
    title_en: str | None = Field(default=None, exclude=True)
    summary_en: str | None = Field(default=None, exclude=True)
    version_kind: VersionKind
    server_port: int | None = None
    base_template: BaseTemplate
    releases: list[Release] = Field(default_factory=list)
    recipe: Recipe = Field(default_factory=Recipe)


EMPTY_OBJECT_SCHEMA: dict[str, JsonValue] = {"type": "object", "properties": {}}


class ToolRecord(CamelModel):
    """Запись каталога инструментов: описание формы плюс рецепт установки."""

    id: str
    title: str
    summary: str
    # Английские тексты — только для интерфейса (см. AgentRecord).
    title_en: str | None = Field(default=None, exclude=True)
    summary_en: str | None = Field(default=None, exclude=True)
    version_kind: VersionKind
    params_schema: ToolParamsSchema = Field(default_factory=lambda: dict(EMPTY_OBJECT_SCHEMA))
    default_params: dict[str, JsonValue] = Field(default_factory=dict)
    version_source: VersionSource | None = None
    releases: list[Release] = Field(default_factory=list)
    recipe: Recipe = Field(default_factory=Recipe)


class Catalog(CamelModel):
    """Загруженный каталог: агенты и инструменты по идентификаторам."""

    agents: dict[str, AgentRecord] = Field(default_factory=dict)
    tools: dict[str, ToolRecord] = Field(default_factory=dict)
