"""Сверка применённого профиля компании с текущими настройками (5.4, 5.12, T-3.14.18).

Общие помощники предпросмотра (`company.service`) и проверки «Доктора»
(`diagnostics.health`): разбор списка исключений `no_proxy`, перевод
`telemetry.disabled` в «телеметрия включена», чтение текущего режима
глобальной политики из отчёта `sbx diagnose` и список стабильных
идентификаторов расхождений (`sbx.proxy`, `app.proxyBypass`, …).
"""

from __future__ import annotations

from collections.abc import Callable, Mapping

from sbx_studio.diagnostics.policy_mode import policy_mode_from_message
from sbx_studio.sbx.models import DiagnoseReport
from sbx_studio.store.settings import CompanyApplied, Settings

#: Стабильные идентификаторы изменений профиля (контракт API и «Доктора»).
CHANGE_SBX_PROXY = "sbx.proxy"
CHANGE_SBX_NO_PROXY = "sbx.noProxy"
CHANGE_SBX_TELEMETRY = "sbx.telemetry"
CHANGE_SBX_POLICY_MODE = "sbx.policyMode"
CHANGE_APP_PROXY_BYPASS = "app.proxyBypass"
CHANGE_APP_DEFAULT_RESOURCES = "app.defaultResources"
CHANGE_CERTIFICATES = "certificates"
CHANGE_PROVIDERS = "providers"

#: Идентификатор проверки глобальной политики в отчёте `sbx diagnose`.
POLICY_CHECK_ID = "global-network-policy"


def split_no_proxy(value: str) -> list[str]:
    """Список исключений прокси из строки настройки `no_proxy` (через запятую)."""
    return [item.strip() for item in value.split(",") if item.strip()]


def join_no_proxy(entries: list[str]) -> str:
    """Строка настройки `no_proxy` из списка исключений профиля."""
    return ",".join(entries)


def setting_value(entry: object | None) -> object:
    """Значение строки таблицы настроек (`SettingEntry` или `SbxSetting`)."""
    return getattr(entry, "value", None)


def setting_text(entry: object | None) -> str:
    """Строковое значение настройки `sbx`; нет настройки или не строка — пусто."""
    value = setting_value(entry)
    if isinstance(value, str):
        return value
    if value is None:
        return ""
    return str(value)


def telemetry_enabled(entry: object | None) -> bool | None:
    """Включена ли телеметрия по настройке `telemetry.disabled`; неизвестно — `None`."""
    value = setting_value(entry)
    if not isinstance(value, bool):
        return None
    return not value


def policy_mode_from_report(report: DiagnoseReport | None) -> str | None:
    """Текущий режим глобальной политики из отчёта `sbx diagnose`; неизвестно — `None`."""
    if report is None:
        return None
    check = next((item for item in report.checks if item.id == POLICY_CHECK_ID), None)
    if check is None:
        return None
    return policy_mode_from_message(check.message)


def applied_has_sbx(applied: CompanyApplied) -> bool:
    """Заданы ли в применённом профиле настройки `sbx`."""
    return any(
        (
            applied.sbx.proxy is not None,
            applied.sbx.no_proxy is not None,
            applied.sbx.telemetry is not None,
            applied.sbx.policy_mode is not None,
        )
    )


def divergence_fields(
    applied: CompanyApplied,
    current: Settings,
    entries: Mapping[str, object],
    policy_mode: str | None,
    *,
    certificate_present: Callable[[str], bool],
    provider_present: Callable[[str], bool],
) -> list[str]:
    """Идентификаторы параметров, разошедшихся с применённым профилем.

    Порядок стабилен: сначала `sbx`, затем приложение, затем сертификаты и
    провайдеры. Пустой список — всё совпадает.
    """
    fields: list[str] = []
    sbx = applied.sbx
    if sbx.proxy is not None and setting_text(entries.get("proxy")) != sbx.proxy:
        fields.append(CHANGE_SBX_PROXY)
    if sbx.no_proxy is not None and split_no_proxy(setting_text(entries.get("no_proxy"))) != list(
        sbx.no_proxy
    ):
        fields.append(CHANGE_SBX_NO_PROXY)
    if sbx.telemetry is not None and telemetry_enabled(entries.get("telemetry.disabled")) != (
        sbx.telemetry
    ):
        fields.append(CHANGE_SBX_TELEMETRY)
    if sbx.policy_mode is not None and policy_mode != sbx.policy_mode:
        fields.append(CHANGE_SBX_POLICY_MODE)

    app = applied.app
    if app.proxy_bypass is not None and list(current.proxy_bypass) != list(app.proxy_bypass):
        fields.append(CHANGE_APP_PROXY_BYPASS)
    if app.default_resources is not None:
        resources = current.default_resources
        if resources is None or (
            resources.cpus != app.default_resources.cpus
            or resources.memory != app.default_resources.memory
        ):
            fields.append(CHANGE_APP_DEFAULT_RESOURCES)
    if any(not certificate_present(name) for name in applied.certificates):
        fields.append(CHANGE_CERTIFICATES)
    if any(not provider_present(provider_id) for provider_id in applied.providers):
        fields.append(CHANGE_PROVIDERS)
    return fields


__all__ = [
    "CHANGE_APP_DEFAULT_RESOURCES",
    "CHANGE_APP_PROXY_BYPASS",
    "CHANGE_CERTIFICATES",
    "CHANGE_PROVIDERS",
    "CHANGE_SBX_NO_PROXY",
    "CHANGE_SBX_POLICY_MODE",
    "CHANGE_SBX_PROXY",
    "CHANGE_SBX_TELEMETRY",
    "POLICY_CHECK_ID",
    "applied_has_sbx",
    "divergence_fields",
    "join_no_proxy",
    "policy_mode_from_report",
    "setting_text",
    "setting_value",
    "split_no_proxy",
    "telemetry_enabled",
]
