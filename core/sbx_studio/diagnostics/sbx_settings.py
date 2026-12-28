"""Настройки ``sbx``: таблица, изменение, сброс, проба пути к реестру (FR-SET-01…05).

Таблица настроек читается командой ``sbx settings ls --json`` (ключ, значение,
тип, источник, признак «требуется перезапуск демона»), меняется — ``settings set
KEY VALUE`` (операция ``settings.apply``), сбрасывается — ``settings unset KEY``
(операция ``settings.unset``). Значение с учётными данными
(``scheme://user:password@host``) ядро наружу отдаёт только маской; маска во
вводе отвергается — пользователь вводит новое значение целиком. Карточки
частых настроек — те же строки таблицы, сгруппированные по идентификатору
карточки. Проба пути к реестру — та же сетевая проба, что строка ``registry``
«Доктора», только по действию пользователя (NFR-PRV-01).

Команды ``settings`` сами поднимают остановленный демон, поэтому перед чтением
и изменением ядро проверяет состояние демона и без работающего демона отвечает
``daemon.not_running`` — автозапуск остаётся за настройкой приложения.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from enum import StrEnum
from typing import Literal, cast

from pydantic import Field, JsonValue

from sbx_studio.diagnostics.daemon import NOT_RUNNING_CODE
from sbx_studio.diagnostics.health import REGISTRY_URL, HealthService, RegistryOutcome
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation
from sbx_studio.ops.models import StepStatus as OpStepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import SettingEntry
from sbx_studio.sbx.commands.setup import format_setting_value, settings_set_requires_restart
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel, UtcDateTime, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.text import Localized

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
VERIFY_MISMATCH_CODE = "sbx_setting.verify_mismatch"
UNSET_FAILED_CODE = "sbx_setting.unset_failed"
REGISTRY_PATH_DEMO_CODE = "registry_path.demo"

#: Заголовки шагов операций ``settings.apply`` и ``settings.unset``.
SETTING_STEP_CODES = ("step.sbx_setting.command", "step.sbx_setting.verify")


# --- маска учётных данных (FR-SET-05) -------------------------------------------


#: Адрес с учётными данными: ``scheme://user:password@host…`` — пароль заменяется.
_CREDENTIALS_IN_URL = re.compile(r"([A-Za-z][A-Za-z0-9+.\-]*://[^:/@\s]+:)([^@\s]+)(@)")

#: Ключи JSON-объектов, чьи строковые значения заменяются целиком (без учёта регистра).
SENSITIVE_JSON_KEYS = frozenset(
    {"token", "secret", "password", "passwd", "api_key", "apikey", "authorization", "cookie"}
)


def mask_credentials_text(value: str) -> tuple[str, bool]:
    """Маскирует пароль в адресах вида ``scheme://user:password@host``; менялось ли."""
    masked, count = _CREDENTIALS_IN_URL.subn(lambda m: f"{m.group(1)}{MASK}{m.group(3)}", value)
    return masked, count > 0


def mask_credentials_value(value: JsonValue) -> tuple[JsonValue, bool]:
    """Маскирует учётные данные в значении настройки; возвращает (значение, менялось ли).

    В строках заменяется пароль в адресе; в JSON — то же для строковых полей
    плюс значения по ключам вида ``token``/``password``/``authorization`` —
    целиком. Числа, булевы и ``null`` остаются как есть.
    """
    changed = False

    def walk(node: JsonValue, *, sensitive: bool = False) -> JsonValue:
        nonlocal changed
        if isinstance(node, str):
            if sensitive:
                changed = True
                return MASK
            masked, hit = mask_credentials_text(node)
            changed = changed or hit
            return masked
        if isinstance(node, list):
            return [walk(item) for item in node]
        if isinstance(node, dict):
            result: dict[str, JsonValue] = {}
            for key, item in node.items():
                result[key] = walk(
                    item, sensitive=isinstance(key, str) and key.lower() in SENSITIVE_JSON_KEYS
                )
            return result
        return node

    return walk(value), changed


# --- служба ---------------------------------------------------------------------


#: Источники значений, при которых переопределение из приложения не подействует:
#: переменная окружения сильнее пользовательского переопределения, как и политика.
LOCKED_SOURCES = frozenset({"env", "admin", "policy"})

#: Известные типы настроек CLI; прочие значения поля ``type`` читаются как ``unknown``.
_KNOWN_SETTING_TYPES = frozenset({"bool", "int", "float", "string", "json"})

#: Итог пробы реестра → статус ответа маршрута.
_REGISTRY_STATUS = {
    "ok": RegistryPathStatus.HEALTHY,
    "proxy": RegistryPathStatus.PROXY_OR_CHANNEL,
    "network": RegistryPathStatus.NETWORK,
}


class SbxSettingsService:
    """Таблица настроек ``sbx``, операции изменения и сброса, проба пути к реестру.

    Команды ``settings`` сами поднимают остановленный демон, поэтому перед
    любым чтением и изменением состояние демона проверяется тем же источником,
    что строка ``daemon`` «Доктора» (``sbx version --json``): демон не работает
    — ``daemon.not_running`` без вызова команд. Чтения идут синхронно —
    маршруты зовут их в потоке; операции — из цикла событий, CLI в потоке.
    """

    def __init__(
        self,
        *,
        client: SbxApi | None,
        engine: OperationEngine,
        health: HealthService,
        demo: bool = False,
    ) -> None:
        self._client = client
        self._engine = engine
        self._health = health
        self._demo = demo

    # --- чтение (FR-SET-01) ----------------------------------------------------

    def table(self) -> SbxSettingsTable:
        """Таблица настроек с маской учётных данных и карточками частых настроек."""
        client = self._require_daemon()
        entries = self._settings_list(client)
        return _build_table(entries)

    def _require_daemon(self) -> SbxApi:
        """Клиент с работающим демоном; иначе ``system.no_sbx`` / ``daemon.not_running``."""
        if self._client is None:
            raise _no_sbx()
        try:
            version = self._client.version()
        except SbxError as error:
            # Состояние демона неизвестно: как «не работает» — команды settings
            # подняли бы демон сами, чего служба не делает (10.49).
            raise CodeError(
                ErrorBody(
                    code=NOT_RUNNING_CODE,
                    technical=error.body.technical or "daemon state is unknown",
                )
            ) from error
        if version.server.state != "running":
            raise _not_running(version.server.state)
        return self._client

    def _settings_list(self, client: SbxApi) -> list[SettingEntry]:
        try:
            return client.settings_list()
        except SbxError as error:
            raise _table_unavailable(error) from error

    # --- операции (FR-SET-02) --------------------------------------------------

    async def submit_set(self, key: str, value: JsonValue) -> Operation:
        """Операция ``settings.apply``: изменить значение с контролем типа.

        Проверки подачи читают CLI — в потоке (цикл событий не стоит); сама
        подача идёт из цикла событий, чтобы двигатель сразу запустил операцию
        (10.6.3): из потока очередь не планируется.
        """
        client = await asyncio.to_thread(self._require_daemon)
        entry = await asyncio.to_thread(self._entry_for_set, client, key, value)
        return self._engine.submit(
            lambda ctx: _run_apply(ctx, client, self._health, self._demo, key, value, entry),
            type="settings.apply",
            title=Localized(code="op.settings.apply", params={"key": key}),
            object=key,
            cancellable=True,
        )

    async def submit_unset(self, key: str) -> Operation:
        """Операция ``settings.unset``: снять пользовательское переопределение."""
        client = await asyncio.to_thread(self._require_daemon)
        await asyncio.to_thread(self._entry_for_unset, client, key)
        return self._engine.submit(
            lambda ctx: _run_unset(ctx, client, self._health, self._demo, key),
            type="settings.unset",
            title=Localized(code="op.settings.unset", params={"key": key}),
            object=key,
            cancellable=True,
        )

    def _entry_for_set(self, client: SbxApi, key: str, value: JsonValue) -> SettingEntry:
        """Проверки подачи: ключ, блокировка, тип, маска во вводе (400 — из маршрута)."""
        entries = self._settings_list(client)
        entry = _find_entry(entries, key)
        if entry.source in LOCKED_SOURCES:
            raise CodeError(
                ErrorBody(
                    code=LOCKED_CODE,
                    params={"key": key, "source": entry.source},
                    technical=f"setting {key} is locked by source {entry.source}",
                )
            )
        expected = _setting_type(entry.type)
        if not _type_ok(expected, value):
            raise CodeError(
                ErrorBody(
                    code=TYPE_MISMATCH_CODE,
                    params={"key": key, "expected": expected, "got": _json_type_name(value)},
                    technical=f"setting {key} expects {expected}, got {_json_type_name(value)}",
                )
            )
        if _contains_mask(value):
            raise CodeError(
                ErrorBody(
                    code=MASKED_VALUE_CODE,
                    params={"key": key},
                    technical=f"value for {key} contains the mask placeholder",
                )
            )
        return entry

    def _entry_for_unset(self, client: SbxApi, key: str) -> SettingEntry:
        """Проверки подачи сброса: ключ есть и переопределён пользователем."""
        entries = self._settings_list(client)
        entry = _find_entry(entries, key)
        if entry.source != "override":
            raise CodeError(
                ErrorBody(
                    code=NO_OVERRIDE_CODE,
                    params={"key": key},
                    technical=f"setting {key} has no user override (source: {entry.source})",
                )
            )
        return entry

    # --- проба пути к реестру (FR-SET-04) ---------------------------------------

    async def registry_path(self) -> RegistryPath:
        """Проба сетевого пути к реестру — та же, что строка ``registry`` «Доктора».

        Идёт только по действию пользователя (NFR-PRV-01); в демо-режиме и без
        сетевых портов пробы нет — ``registry_path.demo`` / «сеть не отвечает».
        """
        if self._demo:
            raise CodeError(
                ErrorBody(
                    code=REGISTRY_PATH_DEMO_CODE,
                    technical="registry probe is disabled in demo mode",
                )
            )
        started = time.monotonic()
        outcome = await self._health.probe_registry()
        elapsed_ms = int((time.monotonic() - started) * 1000)
        if outcome is None:
            # Сетевые пробы отключены в этом окружении: как «сеть не отвечает».
            outcome = RegistryOutcome(status="network")
        status = _REGISTRY_STATUS.get(outcome.status, RegistryPathStatus.UNEXPECTED)
        return RegistryPath(
            checked_at=utcnow(),
            status=status,
            http_status=outcome.http_status,
            elapsed_ms=elapsed_ms,
            url=REGISTRY_URL,
        )


# --- сборка таблицы --------------------------------------------------------------


def _build_table(entries: list[SettingEntry]) -> SbxSettingsTable:
    """Строки таблицы и карточки: карточка — когда в таблице есть хоть один её ключ."""
    rows: list[SbxSetting] = []
    by_key: dict[str, SbxSetting] = {}
    for entry in entries:
        value, masked = mask_credentials_value(entry.value)
        default, _ = mask_credentials_value(entry.default)
        row = SbxSetting(
            key=entry.key,
            value=value,
            default_value=default,
            source=entry.source or "default",
            type=_setting_type(entry.type),
            description=entry.description,
            requires_restart=entry.requires_restart,
            env_var=entry.env_var,
            masked=masked,
            locked=entry.source in LOCKED_SOURCES,
            overridden=entry.source == "override",
        )
        rows.append(row)
        by_key[entry.key] = row
    cards: list[SbxSettingCard] = []
    for card_id, keys in SETTING_CARDS:
        present = [key for key in keys if key in by_key]
        if not present:
            continue
        cards.append(SbxSettingCard(id=card_id, keys=present))
        for key in present:
            by_key[key].cards.append(card_id)
    return SbxSettingsTable(checked_at=utcnow(), cards=cards, entries=rows)


def _find_entry(entries: list[SettingEntry], key: str) -> SettingEntry:
    """Запись по ключу; настройки нет в этой версии — ``sbx_setting.unknown_key``."""
    for entry in entries:
        if entry.key == key:
            return entry
    raise CodeError(
        ErrorBody(
            code=UNKNOWN_KEY_CODE,
            params={"key": key},
            technical=f"setting {key} is not known to the installed sbx",
        )
    )


def _setting_type(raw: str) -> SbxSettingType:
    """Тип настройки: неузнанное значение поля — ``unknown`` (любой JSON)."""
    return cast(SbxSettingType, raw) if raw in _KNOWN_SETTING_TYPES else "unknown"


def _type_ok(expected: SbxSettingType, value: JsonValue) -> bool:
    """Контроль типа подачи: ``bool`` ← boolean, ``int`` ← целое, ``json``/``unknown`` ← любой."""
    if expected == "bool":
        return isinstance(value, bool)
    if expected == "int":
        return isinstance(value, int) and not isinstance(value, bool)
    if expected == "float":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "string":
        return isinstance(value, str)
    return True  # json и unknown — любой JSON


def _json_type_name(value: JsonValue) -> str:
    """Имя типа JSON для параметра ``got`` ошибки ``sbx_setting.type_mismatch``."""
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int):
        return "integer"
    if isinstance(value, float):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    return "null"


def _contains_mask(value: JsonValue) -> bool:
    """Есть ли маска во вводе: пользователь должен ввести значение целиком."""
    if isinstance(value, str):
        return MASK in value
    if isinstance(value, list):
        return any(_contains_mask(item) for item in value)
    if isinstance(value, dict):
        return any(_contains_mask(item) for item in value.values())
    return False


def _register_value_secrets(ctx: OperationContext, value: JsonValue) -> None:
    """Регистрирует строковые части значения в фильтре сокрытия до первой записи в журнал."""
    if isinstance(value, str):
        ctx.secret(value)
    elif isinstance(value, list):
        for item in value:
            _register_value_secrets(ctx, item)
    elif isinstance(value, dict):
        for item in value.values():
            _register_value_secrets(ctx, item)


def _as_bool(value: JsonValue) -> bool | None:
    """Булево значение или строка ``true``/``false`` — как их разбирает CLI."""
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in ("true", "false"):
            return lowered == "true"
    return None


def _as_number(value: JsonValue) -> float | None:
    """Число по правилам разбора значений настроек; булево и прочее — ``None``."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value.strip())
        except ValueError:
            return None
    return None


def _normalized_json(value: JsonValue) -> JsonValue:
    """Каноническое значение для сверки JSON: порядок ключей и 1 == 1.0 не важны."""
    if isinstance(value, bool):
        return ["bool", value]
    if isinstance(value, (int, float)):
        return ["number", float(value)]
    if isinstance(value, str):
        return ["string", value]
    if isinstance(value, list):
        return ["array", [_normalized_json(item) for item in value]]
    if isinstance(value, dict):
        return [
            "object",
            [[key, _normalized_json(value[key])] for key in sorted(value)],
        ]
    return ["null", None]


def _setting_values_match(
    setting_type: SbxSettingType, expected: JsonValue, actual: JsonValue
) -> bool:
    """Сверяет записанное значение с прочитанным по правилам типа настройки."""
    if setting_type == "bool":
        left = _as_bool(expected)
        right = _as_bool(actual)
        return left is not None and left == right
    if setting_type == "int":
        left_number = _as_number(expected)
        right_number = _as_number(actual)
        return (
            left_number is not None
            and right_number is not None
            and right_number.is_integer()
            and left_number == right_number
        )
    if setting_type == "float":
        left_number = _as_number(expected)
        right_number = _as_number(actual)
        return left_number is not None and right_number is not None and left_number == right_number
    if setting_type == "string":
        return isinstance(expected, str) and isinstance(actual, str) and expected == actual
    return _normalized_json(expected) == _normalized_json(actual)


# --- обработчики операций ---------------------------------------------------------


def _step(code: str, **params: JsonValue) -> Localized:
    return Localized(code=code, params=params)


def _cli_value(value: JsonValue, setting_type: str) -> str:
    """Значение для аргумента CLI: скаляры — как ``format_setting_value``, json — компактно.

    Для типа ``json`` даже строка уходит компактным JSON (в кавычках) — CLI
    разбирает аргумент по типу настройки.
    """
    if setting_type in ("json", "unknown") or not isinstance(value, (str, bool, int, float)):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return format_setting_value(value)


def _journal_value(value: JsonValue, setting_type: str) -> str:
    """Значение для журнала операции: учётные данные в адресах скрыты сразу."""
    if setting_type not in ("json", "unknown") and isinstance(value, str):
        masked, _ = mask_credentials_text(value)
        return masked
    masked_value, _ = mask_credentials_value(value)
    return _cli_value(masked_value, setting_type)


async def _run_apply(
    ctx: OperationContext,
    client: SbxApi,
    health: HealthService,
    demo: bool,
    key: str,
    value: JsonValue,
    entry: SettingEntry,
) -> None:
    """``sbx settings set KEY VALUE`` → подтверждение чтением ``settings get``."""
    try:
        await checkpoint(ctx)
        if demo:
            await _demo_steps(ctx, key, applied=True)
            return
        formatted = _cli_value(value, entry.type)
        _register_value_secrets(ctx, value)
        await checkpoint(ctx)
        ctx.step("command", _step("step.sbx_setting.command"), OpStepStatus.RUNNING)
        await ctx.log(f"running sbx settings set {key} {_journal_value(value, entry.type)}")
        try:
            output = await call_cli(ctx, client, client.settings_set, key, formatted)
        except SbxError as error:
            for line in error.body.output.splitlines():
                await ctx.log(line, LogLevel.ERROR)
            raise _apply_failed(key, error) from error
        requires_restart = entry.requires_restart or settings_set_requires_restart(output)
        ctx.step(
            "command",
            _step("step.sbx_setting.command"),
            OpStepStatus.SUCCEEDED,
            detail={"key": key, "requiresRestart": requires_restart},
        )
        ctx.set_cancellable(False)
        await ctx.log("settings set is done; the operation continues without cancellation")

        await checkpoint(ctx)
        ctx.step("verify", _step("step.sbx_setting.verify"), OpStepStatus.RUNNING)
        try:
            read = await asyncio.to_thread(client.settings_get, key)
        except SbxError as error:
            raise _apply_failed(key, error) from error
        verify_value, masked = mask_credentials_value(read.value)
        if masked:
            await ctx.log("value contains credentials; it is shown masked", LogLevel.WARNING)
        if not _setting_values_match(_setting_type(entry.type), value, read.value):
            # Фактическое значение тоже проходит фильтр сокрытия операции.
            _register_value_secrets(ctx, read.value)
            expected_value, _ = mask_credentials_value(value)
            ctx.step(
                "verify",
                _step("step.sbx_setting.verify"),
                OpStepStatus.FAILED,
                detail={"key": key, "expected": expected_value, "actual": verify_value},
            )
            await ctx.log(
                f"setting {key} is not applied: read value differs from written", LogLevel.ERROR
            )
            raise CodeError(
                ErrorBody(
                    code=VERIFY_MISMATCH_CODE,
                    params={"key": key, "expected": expected_value, "actual": verify_value},
                    technical=f"setting {key} value read back differs from the written value",
                )
            )
        ctx.step(
            "verify",
            _step("step.sbx_setting.verify"),
            OpStepStatus.SUCCEEDED,
            detail={"key": key, "requiresRestart": requires_restart, "value": verify_value},
        )
        await ctx.log(f"setting {key} is applied")
        if requires_restart:
            await ctx.log(
                "daemon restart required to apply setting; running sandboxes will stop",
                LogLevel.WARNING,
            )
    finally:
        health.invalidate()


async def _run_unset(
    ctx: OperationContext, client: SbxApi, health: HealthService, demo: bool, key: str
) -> None:
    """``sbx settings unset KEY`` → подтверждение чтением ``settings get``."""
    try:
        await checkpoint(ctx)
        if demo:
            await _demo_steps(ctx, key, applied=False)
            return
        await checkpoint(ctx)
        ctx.step("command", _step("step.sbx_setting.command"), OpStepStatus.RUNNING)
        await ctx.log(f"running sbx settings unset {key}")
        try:
            await call_cli(ctx, client, client.settings_unset, key)
        except SbxError as error:
            for line in error.body.output.splitlines():
                await ctx.log(line, LogLevel.ERROR)
            raise _unset_failed(key, error) from error
        ctx.step(
            "command",
            _step("step.sbx_setting.command"),
            OpStepStatus.SUCCEEDED,
            detail={"key": key},
        )
        ctx.set_cancellable(False)
        await ctx.log("settings unset is done; the operation continues without cancellation")

        await checkpoint(ctx)
        ctx.step("verify", _step("step.sbx_setting.verify"), OpStepStatus.RUNNING)
        try:
            read = await asyncio.to_thread(client.settings_get, key)
        except SbxError as error:
            raise _unset_failed(key, error) from error
        if read.source == "override":
            ctx.step("verify", _step("step.sbx_setting.verify"), OpStepStatus.FAILED)
            await ctx.log(f"override of {key} is still present", LogLevel.ERROR)
            raise CodeError(
                ErrorBody(
                    code=UNSET_FAILED_CODE,
                    params={"key": key, "exitCode": 0},
                    technical=f"setting {key} still has a user override after unset",
                )
            )
        ctx.step(
            "verify",
            _step("step.sbx_setting.verify"),
            OpStepStatus.SUCCEEDED,
            detail={"key": key},
        )
        await ctx.log(f"override of {key} is removed")
    finally:
        health.invalidate()


async def _demo_steps(ctx: OperationContext, key: str, *, applied: bool) -> None:
    """Демо-режим: шаги отмечаются успешными без вызова CLI (10.12)."""
    what = "settings set" if applied else "settings unset"
    ctx.step("command", _step("step.sbx_setting.command"), OpStepStatus.SUCCEEDED)
    await ctx.log(f"demo mode: sbx {what} {key} is simulated")
    detail: dict[str, JsonValue] = {"key": key}
    if applied:
        detail.update({"requiresRestart": False, "value": None})
    ctx.step("verify", _step("step.sbx_setting.verify"), OpStepStatus.SUCCEEDED, detail=detail)
    await ctx.log("demo mode: settings change is simulated")


def _apply_failed(key: str, error: SbxError) -> CodeError:
    """Команда ``settings set`` не удалась; вывод CLI — в теле ошибки и журнале."""
    return CodeError(
        ErrorBody(
            code=APPLY_FAILED_CODE,
            params={"key": key, "exitCode": error.exit_code if error.exit_code is not None else 0},
            technical=error.body.technical or "sbx settings set failed",
            output=error.body.output,
        )
    )


def _unset_failed(key: str, error: SbxError) -> CodeError:
    return CodeError(
        ErrorBody(
            code=UNSET_FAILED_CODE,
            params={"key": key, "exitCode": error.exit_code if error.exit_code is not None else 0},
            technical=error.body.technical or "sbx settings unset failed",
            output=error.body.output,
        )
    )


def _table_unavailable(error: SbxError) -> CodeError:
    return CodeError(
        ErrorBody(
            code=TABLE_UNAVAILABLE_CODE,
            params={"exitCode": error.exit_code if error.exit_code is not None else 0},
            technical=error.body.technical or "sbx settings ls failed",
            output=error.body.output,
        )
    )


def _not_running(state: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code=NOT_RUNNING_CODE,
            params={"state": state},
            technical=f"daemon is not running (state: {state}); settings commands would start it",
        )
    )


def _no_sbx() -> CodeError:
    return CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))


__all__ = [
    "APPLY_FAILED_CODE",
    "LOCKED_CODE",
    "LOCKED_SOURCES",
    "MASK",
    "MASKED_VALUE_CODE",
    "NO_OVERRIDE_CODE",
    "REGISTRY_PATH_DEMO_CODE",
    "SENSITIVE_JSON_KEYS",
    "SETTING_CARDS",
    "SETTING_STEP_CODES",
    "TABLE_UNAVAILABLE_CODE",
    "TYPE_MISMATCH_CODE",
    "UNKNOWN_KEY_CODE",
    "UNSET_FAILED_CODE",
    "VERIFY_MISMATCH_CODE",
    "RegistryPath",
    "RegistryPathStatus",
    "SbxSetting",
    "SbxSettingCard",
    "SbxSettingType",
    "SbxSettingValue",
    "SbxSettingsService",
    "SbxSettingsTable",
    "mask_credentials_text",
    "mask_credentials_value",
]
