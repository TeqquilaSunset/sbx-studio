"""Таблица возможностей и деградации по версиям CLI (7.6, уточнено проверкой CH-19).

CH-19: все 110 команд раздела 7.2 есть в 0.55.2, 0.56.0 и 0.57.0; машинный вывод
не деградировал (в 0.57.0 только добавления: облачный флаг ``--type``); возможности
из таблицы 7.6 доступны во всех трёх версиях. Проверенный диапазон - 0.55.2-0.57.0;
версии вне диапазона дают предупреждение (FR-GEN-12).
Запасной путь при отсутствии записи - пробы справки ``<команда> --help``
(для подкоманд ``kit builder history`` - ``sbx help <команда>``, камень CH-19).
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType

#: Проверенный диапазон версий (CH-19): включительно.
VERIFIED_MIN = (0, 55, 2)
VERIFIED_MAX = (0, 57, 0)

#: Ключи возможностей таблицы 7.6 (стабильный контракт для интерфейса).
KEY_PORT_GROUP = "port_group"
KEY_POLICY_LOG_JSON = "policy_log_json"
KEY_POLICY_APPROVAL_LS_JSON = "policy_approval_ls_json"
KEY_SECRET_LS_JSON = "secret_ls_json"
KEY_CREATE_RESOURCES = "create_resources"
KEY_EXEC_ENV = "exec_env"
KEY_KIT_VALIDATE_OFFLINE = "kit_validate_offline"
KEY_RUN_TEMPLATE = "run_template"
KEY_VERSION_JSON = "version_json"
# Флаг --detach у daemon start (T-3.6.1): приложение поднимает демон только
# с ним. В проверенных версиях справка команды его показывает (справка 0.57.0);
# для версий вне таблицы решает проба справки.
KEY_DAEMON_DETACH = "daemon_detach"

_CAPABILITY_KEYS: tuple[str, ...] = (
    KEY_PORT_GROUP,
    KEY_POLICY_LOG_JSON,
    KEY_POLICY_APPROVAL_LS_JSON,
    KEY_SECRET_LS_JSON,
    KEY_CREATE_RESOURCES,
    KEY_EXEC_ENV,
    KEY_KIT_VALIDATE_OFFLINE,
    KEY_RUN_TEMPLATE,
    KEY_VERSION_JSON,
    KEY_DAEMON_DETACH,
)

_ALL_PRESENT: dict[str, bool] = dict.fromkeys(_CAPABILITY_KEYS, True)

#: Возможности проверенных версий (CH-19: деградаций между 0.55.2, 0.56.0 и 0.57.0 нет).
TABLE: Mapping[str, Mapping[str, bool]] = MappingProxyType(
    {
        "0.55.2": MappingProxyType(_ALL_PRESENT),
        "0.56.0": MappingProxyType(_ALL_PRESENT),
        "0.57.0": MappingProxyType(_ALL_PRESENT),
    }
)


@dataclass(frozen=True)
class CapabilityProbe:
    """Проба справки для версии, которой нет в таблице.

    ``args`` — аргументы пробы; ``requires_flag`` — строка, которая должна быть
    в тексте справки (``None`` — достаточно кода выхода 0).
    """

    key: str
    args: tuple[str, ...]
    requires_flag: str | None


#: Пробы возможностей 7.6. Для подкоманд, у которых ``--help`` требует демон
#: (kit builder history), — форма ``sbx help <команда>`` (CH-19).
PROBES: tuple[CapabilityProbe, ...] = (
    CapabilityProbe(KEY_PORT_GROUP, ("port", "--help"), None),
    CapabilityProbe(KEY_POLICY_LOG_JSON, ("policy", "log", "--help"), "--json"),
    CapabilityProbe(KEY_POLICY_APPROVAL_LS_JSON, ("policy", "approval", "ls", "--help"), "--json"),
    CapabilityProbe(KEY_SECRET_LS_JSON, ("secret", "ls", "--help"), "--json"),
    CapabilityProbe(KEY_CREATE_RESOURCES, ("create", "--help"), "--cpus"),
    CapabilityProbe(KEY_EXEC_ENV, ("exec", "--help"), "--env"),
    CapabilityProbe(KEY_KIT_VALIDATE_OFFLINE, ("kit", "validate", "--help"), "--offline"),
    CapabilityProbe(KEY_RUN_TEMPLATE, ("run", "--help"), "--template"),
    CapabilityProbe(KEY_VERSION_JSON, ("version", "--help"), "--json"),
    CapabilityProbe(KEY_DAEMON_DETACH, ("daemon", "start", "--help"), "--detach"),
)

_FLAG_PATTERN = r"(?<![\w-]){flag}(?![\w-])"


def has_flag(text: str, flag: str) -> bool:
    """Ищет флаг по границам слов: ``--env`` не совпадает с ``--env-file``."""
    pattern = re.compile(_FLAG_PATTERN.format(flag=re.escape(flag)))
    return pattern.search(text) is not None


_VERSION_RE = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)")


def parse_version(version: str) -> tuple[int, int, int] | None:
    """``v0.56.0`` → (0, 56, 0); неразобираемое — ``None``."""
    match = _VERSION_RE.match(version.strip())
    if match is None:
        return None
    return (int(match.group(1)), int(match.group(2)), int(match.group(3)))


def is_verified(version: str) -> bool:
    """Версия внутри проверенного диапазона 0.55.2-0.57.0 (CH-19)."""
    parsed = parse_version(version)
    if parsed is None:
        return False
    return VERIFIED_MIN <= parsed <= VERIFIED_MAX


def table_capabilities(version: str) -> dict[str, bool] | None:
    """Возможности из таблицы по точной версии; записи нет — ``None``."""
    parsed = parse_version(version)
    if parsed is None:
        return None
    normalized = ".".join(str(part) for part in parsed)
    entry = TABLE.get(normalized)
    return dict(entry) if entry is not None else None
