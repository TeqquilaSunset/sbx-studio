"""Настройки приложения: `settings.json` с версией схемы и атомарной записью.

Раздел 5.4 модели данных; требование FR-APP-02.
"""

from __future__ import annotations

import contextlib
import json
import logging
import threading
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Literal

from pydantic import ConfigDict, Field, JsonValue, model_validator

from sbx_studio.shared.models import CamelModel, UtcDateTime
from sbx_studio.store.atomic import atomic_write_bytes, to_json_bytes

_logger = logging.getLogger(__name__)

LIBRARY_ID_PATTERN = r"^lib-[0-9a-f]{8}$"

# Предел имени библиотеки — один на все места: модель настроек, служба библиотеки
# и запрос переименования. Больший предел дал бы сырую ошибку ValidationError.
LIBRARY_NAME_MAX_LENGTH = 80


class LibraryRef(CamelModel):
    """Библиотека образов в списке настроек; `id` неизменяем, `path` — машинный путь."""

    id: str = Field(pattern=LIBRARY_ID_PATTERN)
    name: str = Field(min_length=1, max_length=LIBRARY_NAME_MAX_LENGTH)
    path: str = Field(min_length=1)


class LoggingSettings(CamelModel):
    """Настройки журнала: уровень, срок хранения записей и журналов, число операций.

    Срок хранения истории и число терминальных операций в памяти берутся отсюда
    при старте и применяются при смене настроек (NFR-OBS-02, FR-OPS-07, FR-APP-05).
    """

    level: Literal["debug", "info", "warning", "error"] = "info"
    # Срок хранения истории и ротированных файлов журнала — 30 дней по умолчанию.
    retention_days: int = Field(default=30, ge=1, le=365)
    # Сколько последних терминальных операций держится в памяти и архиве (5.5).
    max_operations: int = Field(default=200, ge=10, le=5000)


class ShellSettings(CamelModel):
    """Настройки оболочки для рабочего стола (FR-PRF-10): автозапуск и сворачивание в трей."""

    autostart: bool = False
    close_to_tray: bool = True


class DefaultResources(CamelModel):
    """Ресурсы песочниц по умолчанию (5.4, FR-REG-14).

    Своя копия `ImageResources` (5.2.5): `store` не импортирует `library`
    (обратная зависимость `library.service` → `store.settings`), а поля и
    ограничения те же — `cpus` ≥ 1, `memory` строкой вида `2g`, пустой блок
    не значил бы ничего и отклоняется.
    """

    cpus: int | None = Field(default=None, ge=1)
    memory: str | None = None

    @model_validator(mode="after")
    def _needs_cpus_or_memory(self) -> DefaultResources:
        if self.cpus is None and self.memory is None:
            raise ValueError("default resources needs cpus or memory")
        return self


class AppliedSbxSettings(CamelModel):
    """Применённые значения настроек `sbx` из профиля компании (5.4, 5.12).

    `None` — поле в профиле не задано и не менялось; значения хранятся в
    терминах профиля (`telemetry: true` — телеметрия включена, в `sbx` ей
    соответствует `telemetry.disabled=false`), чтобы «Доктор» сверял их без
    обратного пересчёта.
    """

    proxy: str | None = None
    no_proxy: list[str] | None = None
    telemetry: bool | None = None
    policy_mode: str | None = None


class AppliedAppSettings(CamelModel):
    """Применённые настройки приложения из профиля компании (5.4, 5.12)."""

    proxy_bypass: list[str] | None = None
    default_resources: DefaultResources | None = None


class CompanyApplied(CamelModel):
    """Запись о применении профиля компании (5.4, 5.12, T-3.14.16).

    Хранится вместо самого профиля: при следующем чтении хранилища профиль
    сверяется с применёнными значениями (T-3.14.18). `digest` — digest
    манифеста артефакта; `sbx`, `app`, `certificates`, `providers` — что
    именно применено, для «Доктора».
    """

    store_id: str
    title: str
    version: str
    digest: str
    applied_at: UtcDateTime
    sbx: AppliedSbxSettings = Field(default_factory=AppliedSbxSettings)
    app: AppliedAppSettings = Field(default_factory=AppliedAppSettings)
    certificates: list[str] = Field(default_factory=list)
    providers: list[str] = Field(default_factory=list)


class Settings(CamelModel):
    """Содержимое `settings.json`; поля этапа 2 добавляются по мере появления экранов."""

    # Неизвестные поля не считают файл испорченным: их пишет более новая версия
    # приложения. Хранилище сохраняет их при записи нетронутыми (см. SettingsStore).
    model_config = ConfigDict(extra="ignore")

    # Версия схемы. Файл более новой версии читается: известные поля применяются,
    # номер версии при записи сохраняется.
    version: int = Field(default=1, ge=1)
    language: Literal["auto", "ru", "en"] = "auto"
    theme: Literal["system", "light", "dark"] = "system"
    accent: Literal["blue", "teal", "plum", "graphite"] = "blue"
    libraries: list[LibraryRef] = Field(default_factory=list)
    current_library: str | None = None
    workspaces_root: str | None = None
    server_port: int = Field(default=0, ge=0, le=65535)
    logging: LoggingSettings = LoggingSettings()
    # Настройки оболочки; в старом файле без поля — значения по умолчанию.
    shell: ShellSettings = ShellSettings()
    # Автозапуск демона sbx при старте ядра (FR-DIA-07, T-3.6.1); поле
    # с умолчанием — версия схемы не поднимается.
    daemon_auto_start: bool = True
    # Системные уведомления о входящих разрешениях (FR-NET-08, T-3.2.1);
    # выключено по умолчанию — разрешение браузера на уведомления запрашивает
    # интерфейс явным действием пользователя.
    approval_system_notifications: bool = False
    # Хосты, всегда скрытые в журнале отсечённых (FR-NET-06).
    hidden_hosts: list[str] = Field(default_factory=list)
    # Внутренние адреса в обход системного прокси для запросов самого
    # приложения (T-3.14.17, 5.4): точный хост, суффикс `*.domain`/`.domain`,
    # IP или CIDR. Пусто — только правила обхода ОС; список заполняет профиль
    # компании (`app.proxyBypass`) или настройки через API.
    proxy_bypass: list[str] = Field(default_factory=list)
    # Ресурсы песочниц по умолчанию из профиля компании (`app.defaultResources`,
    # T-3.14.16); через PATCH настроек не меняется — только применением профиля.
    default_resources: DefaultResources | None = None
    # Запись о применении профиля компании (T-3.14.16, T-3.14.18): хранилище,
    # профиль, версия, digest, дата и применённые значения для сверки «Доктора».
    company_profile: CompanyApplied | None = None
    advanced_mode: bool = False
    # Упрощённый режим интерфейса (FR-APP-08, T-3.11.4): скрыть разделы сборки
    # образов и настройки окружения. Выключен — полный интерфейс; решение о
    # режиме принимает интерфейс, ядро только хранит значение.
    simple_interface: bool = False
    # Где хранить пароль сервера агента профилей запуска (FR-PRF-06, T-3.11.14):
    # одна настройка на все профили — место хранения свойственно машине, а не
    # профилю. `keyring` — хранилище учётных данных ОС, `memory` — память ядра
    # до его перезапуска, `file` — файл профиля.
    server_password_store: Literal["keyring", "memory", "file"] = "keyring"
    demo: bool = False
    onboarding: dict[str, JsonValue] = Field(default_factory=dict)


def new_library_id() -> str:
    return "lib-" + uuid.uuid4().hex[:8]


# Ключи, которые модель понимает (в обоих видах имени); всё прочее — чужое и сохраняется как есть.
_KNOWN_KEYS = frozenset(Settings.model_fields) | {
    field.alias for field in Settings.model_fields.values()
}


class SettingsStore:
    """Читает и пишет настройки; чтение-изменение-запись атомарны между потоками.

    Поля, которых эта версия не знает, и номер более новой версии схемы переживают
    запись: после возврата к старой версии приложения и обратно ничего не теряется.
    """

    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.RLock()
        self._extra: dict[str, JsonValue] = {}
        self._data = self._read()
        self._listeners: list[Callable[[Settings], None]] = []

    @property
    def path(self) -> Path:
        return self._path

    @property
    def data(self) -> Settings:
        """Текущие настройки; изменять их можно только через `update` или `replace`."""
        with self._lock:
            return self._data.model_copy(deep=True)

    def add_listener(self, callback: Callable[[Settings], None]) -> None:
        """Регистрирует слушателя: вызывается после успешного `update`/`replace` (FR-OPS-07)."""
        with self._lock:
            self._listeners.append(callback)

    def update(self, mutate: Callable[[Settings], None]) -> Settings:
        """Меняет копию, проверяет и записывает; при ошибке проверки файл остаётся прежним."""
        with self._lock:
            draft = self._data.model_copy(deep=True)
            mutate(draft)
            return self._save(draft)

    def replace(self, settings: Settings) -> Settings:
        with self._lock:
            return self._save(settings)

    def _read(self) -> Settings:
        if not self._path.exists():
            # Чистая установка: режим сотрудника включён (FR-APP-11, T-3.14.1).
            # Существующая установка без ключа читается поумолчанию — false.
            return Settings(simple_interface=True)
        try:
            document = json.loads(self._path.read_bytes())
            if not isinstance(document, dict):
                raise ValueError("settings: expected a JSON object")
            data = Settings.model_validate(document)
        except (OSError, ValueError) as error:
            broken = self._path.with_name(f"{self._path.name}.corrupt-{uuid.uuid4().hex[:8]}")
            with contextlib.suppress(OSError):
                self._path.replace(broken)
            _logger.warning(
                "settings unreadable, defaults used: %s: %s", type(error).__name__, error
            )
            return Settings()
        self._extra = {key: value for key, value in document.items() if key not in _KNOWN_KEYS}
        if data.version != 1:
            _logger.warning(
                "settings were written by a newer version (schema %d): "
                "known fields applied, the rest kept as is",
                data.version,
            )
        return self._normalize(data)

    def _save(self, data: Settings) -> Settings:
        data = self._normalize(data)
        payload = data.model_dump(mode="json", by_alias=True)
        payload.update(self._extra)  # поля более новой версии — нетронутыми
        atomic_write_bytes(self._path, to_json_bytes(payload))
        self._data = data
        for callback in list(self._listeners):
            try:
                callback(data.model_copy(deep=True))
            except Exception:
                # Слушатель не должен ронять уже сохранённое обновление настроек.
                _logger.exception("settings listener failed")
        return data.model_copy(deep=True)

    @staticmethod
    def _normalize(data: Settings) -> Settings:
        # Текущая библиотека всегда одна из списка; после удаления — первая или никакая.
        ids = [item.id for item in data.libraries]
        if data.current_library not in ids:
            data.current_library = ids[0] if ids else None
        return data
