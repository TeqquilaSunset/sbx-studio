"""Настройки ``sbx``: модели и коды контракта (FR-SET-01…05; T-3.6.9, T-3.6.10, T-3.6.11).

Таблица настроек читается командой ``sbx settings ls --json`` (ключ, значение,
тип, источник, признак «требуется перезапуск демона»), меняется — ``settings set
KEY VALUE``, сбрасывается — ``settings unset KEY``; обе команды идут операциями
с журналом. Значение с учётными данными (``scheme://user:password@host``) ядро
наружу отдаёт только маской. Карточки частых настроек — те же строки таблицы,
сгруппированные по идентификатору карточки.

Команды ``settings`` сами поднимают остановленный демон, поэтому перед чтением
и изменением ядро проверяет состояние демона и без работающего демона отвечает
``daemon.not_running`` — автозапуск остаётся за настройкой приложения.
"""

from __future__ import annotations

from enum import StrEnum
from typing import Literal

from pydantic import Field, JsonValue

from sbx_studio.shared.models import CamelModel, UtcDateTime

#: Чем ядро заменяет пароль в адресе с учётными данными.
MASK = "••••••"

SbxSettingType = Literal["bool", "int", "float", "string", "json", "unknown"]

#: Карточки частых настроек (FR-SET-03): идентификатор и ключи в порядке показа;
#: первый ключ — главный. Ключей нет в установленной версии — карточки нет.
SETTING_CARDS: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "proxy",
        ("proxy", "proxy.daemon", "proxy.sandbox", "proxy.integratedAuth", "proxy.sshDirect"),
    ),
    ("proxy_exclusions", ("no_proxy", "no_proxy.daemon", "no_proxy.sandbox")),
    ("telemetry", ("telemetry.disabled",)),
    ("kit_sources", ("kit.allowedSources",)),
    ("local_kits", ("kit.allowLocalKits",)),
    ("diagnostics_upload", ("diagnostics.autoUpload",)),
)


class SbxSetting(CamelModel):
    """Строка таблицы настроек ``sbx``.

    ``value`` — вычисленное значение (с маской вместо учётных данных, тогда
    ``masked``); ``source`` — как у ``sbx`` (``default``, ``override``, ``env``…);
    ``locked`` — переопределение не подействует (задаётся переменной окружения
    или политикой); ``overridden`` — есть пользовательское переопределение,
    его можно сбросить; ``cards`` — карточки, куда входит строка.
    """

    key: str
    value: JsonValue | None = None
    default_value: JsonValue | None = None
    source: str = "default"
    type: SbxSettingType = "unknown"
    description: str = ""
    requires_restart: bool = False
    env_var: str | None = None
    masked: bool = False
    locked: bool = False
    overridden: bool = False
    cards: list[str] = Field(default_factory=list)


class SbxSettingCard(CamelModel):
    """Карточка частой настройки: идентификатор и ключи строк таблицы."""

    id: str
    keys: list[str] = Field(default_factory=list)


class SbxSettingsTable(CamelModel):
    """Таблица настроек ``sbx`` и карточки частых настроек."""

    checked_at: UtcDateTime
    cards: list[SbxSettingCard] = Field(default_factory=list)
    entries: list[SbxSetting] = Field(default_factory=list)


class SbxSettingValue(CamelModel):
    """Новое значение настройки — JSON с типом, равным типу настройки."""

    value: JsonValue


class RegistryPathStatus(StrEnum):
    """Итог проверки сетевого пути к реестру (FR-SET-04)."""

    HEALTHY = "healthy"
    PROXY_OR_CHANNEL = "proxy_or_channel"
    NETWORK = "network"
    UNEXPECTED = "unexpected"


class RegistryPath(CamelModel):
    """Ответ реестра на неавторизованный запрос: 401 — путь здоров, 5xx — прокси или канал."""

    checked_at: UtcDateTime
    status: RegistryPathStatus
    http_status: int | None = None
    elapsed_ms: int | None = None
    url: str


# --- коды контракта: переведены в словарях интерфейса (common) -----------------
TABLE_UNAVAILABLE_CODE = "sbx_settings.unavailable"
UNKNOWN_KEY_CODE = "sbx_setting.unknown_key"
LOCKED_CODE = "sbx_setting.locked"
TYPE_MISMATCH_CODE = "sbx_setting.type_mismatch"
MASKED_VALUE_CODE = "sbx_setting.masked_value"
NO_OVERRIDE_CODE = "sbx_setting.no_override"
APPLY_FAILED_CODE = "sbx_setting.apply_failed"
UNSET_FAILED_CODE = "sbx_setting.unset_failed"
REGISTRY_PATH_DEMO_CODE = "registry_path.demo"

#: Заголовки шагов операций ``settings.apply`` и ``settings.unset``.
SETTING_STEP_CODES = ("step.sbx_setting.command", "step.sbx_setting.verify")

__all__ = [
    "APPLY_FAILED_CODE",
    "LOCKED_CODE",
    "MASK",
    "MASKED_VALUE_CODE",
    "NO_OVERRIDE_CODE",
    "REGISTRY_PATH_DEMO_CODE",
    "SETTING_CARDS",
    "SETTING_STEP_CODES",
    "TABLE_UNAVAILABLE_CODE",
    "TYPE_MISMATCH_CODE",
    "UNKNOWN_KEY_CODE",
    "UNSET_FAILED_CODE",
    "RegistryPath",
    "RegistryPathStatus",
    "SbxSetting",
    "SbxSettingCard",
    "SbxSettingType",
    "SbxSettingValue",
    "SbxSettingsTable",
]
