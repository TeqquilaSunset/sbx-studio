"""Проверка «Доктора»: сверка настроек с применённым профилем компании (T-3.14.18).

Провайдер `check_company_profile` запускается отдельно поверх `HealthService`:
запись о применении — в `settings.json`, текущие настройки `sbx` — из
подставного клиента (список настроек и отчёт `sbx diagnose`), файлы
сертификатов и провайдеров — в библиотеке.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

from sbx_studio.company.compare import (
    CHANGE_APP_DEFAULT_RESOURCES,
    CHANGE_APP_PROXY_BYPASS,
    CHANGE_CERTIFICATES,
    CHANGE_PROVIDERS,
    CHANGE_SBX_NO_PROXY,
    CHANGE_SBX_POLICY_MODE,
    CHANGE_SBX_PROXY,
    CHANGE_SBX_TELEMETRY,
)
from sbx_studio.diagnostics.health import (
    HealthDeps,
    HealthService,
    check_company_profile,
)
from sbx_studio.library.service import LibraryService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import SettingEntry
from sbx_studio.sbx.models import (
    ClientVersion,
    DiagnoseCheck,
    DiagnoseReport,
    ServerVersion,
    VersionInfo,
)
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.store.settings import (
    AppliedAppSettings,
    AppliedSbxSettings,
    CompanyApplied,
    DefaultResources,
    SettingsStore,
)

PROFILE_TITLE = "Профиль компании «Пример»"
PROFILE_VERSION = "2027.01"


def _entry(key: str, value: Any, type_: str = "string") -> SettingEntry:
    return SettingEntry(key=key, value=value, source="override", default=value, type=type_)


class _HealthSbx:
    """Минимальный клиент для проверки: список настроек и отчёт diagnose."""

    def __init__(
        self,
        entries: list[SettingEntry] | None = None,
        *,
        policy_mode: str = "deny-all",
        settings_error: SbxError | None = None,
    ) -> None:
        self.entries = entries if entries is not None else []
        self.policy_mode = policy_mode
        self.settings_error = settings_error

    def version(self, *, on_output: Any = None) -> VersionInfo:
        return VersionInfo(
            client=ClientVersion(version="v0.57.0"),
            server=ServerVersion(state="running", version="v0.57.0"),
        )

    def settings_list(self, *, on_output: Any = None) -> list[SettingEntry]:
        if self.settings_error is not None:
            raise self.settings_error
        return self.entries

    def diagnose(self, *, on_output: Any = None) -> DiagnoseReport:
        return DiagnoseReport(
            checks=[
                DiagnoseCheck(
                    id="global-network-policy",
                    name="Global network policy",
                    status="pass",
                    message=f"initialized ({self.policy_mode})",
                )
            ]
        )

    def cancel_active(self) -> int:
        return 0

    def as_api(self) -> SbxApi:
        return cast(SbxApi, self)


def _matching_entries() -> list[SettingEntry]:
    return [
        _entry("proxy", "http://proxy.corp.example:8080"),
        _entry("no_proxy", "nexus.corp.example,*.corp.example"),
        _entry("telemetry.disabled", True, type_="bool"),
    ]


def _applied(*, with_sbx: bool = True, with_assets: bool = True) -> CompanyApplied:
    return CompanyApplied(
        store_id="corp",
        title=PROFILE_TITLE,
        version=PROFILE_VERSION,
        digest="sha256:" + "a" * 64,
        applied_at=datetime(2027, 1, 1, 10, 0, tzinfo=UTC),
        sbx=(
            AppliedSbxSettings(
                proxy="http://proxy.corp.example:8080",
                no_proxy=["nexus.corp.example", "*.corp.example"],
                telemetry=False,
                policy_mode="deny-all",
            )
            if with_sbx
            else AppliedSbxSettings()
        ),
        app=AppliedAppSettings(
            proxy_bypass=["nexus.corp.example", "10.0.0.0/8"],
            default_resources=DefaultResources(cpus=2, memory="4g"),
        ),
        certificates=["demo-ca"] if with_assets else [],
        providers=["demo-cloud"] if with_assets else [],
    )


class _Deps:
    def __init__(
        self,
        tmp_path: Path,
        *,
        applied: CompanyApplied | None = None,
        entries: list[SettingEntry] | None = None,
        policy_mode: str = "deny-all",
        with_client: bool = True,
        with_settings_store: bool = True,
        with_assets: bool = True,
        settings_error: SbxError | None = None,
        app_settings_match: bool = True,
    ) -> None:
        self.settings_store = SettingsStore(tmp_path / "data" / "settings.json")
        self.library = LibraryService(self.settings_store)
        self.library.create_library(tmp_path / "lib", "Test library")
        if applied is not None:
            self.settings_store.update(lambda draft: _set(draft, applied))
        if app_settings_match:
            self.settings_store.update(lambda draft: _set_app(draft, applied))
        else:
            self.settings_store.update(_set_other_app)
        if with_assets:
            bound = self.library.current()
            bound.write_certificate("demo-ca", b"-----BEGIN CERTIFICATE-----\nAA==\n")
            bound.write_document(
                "provider",
                "demo-cloud",
                {
                    "schema": 1,
                    "title": "Демо-облако",
                    "endpoint": "https://api.demo-cloud.test/v1",
                    "models": [{"id": "demo-fast"}],
                },
                None,
            )
        client = (
            _HealthSbx(
                entries if entries is not None else _matching_entries(),
                policy_mode=policy_mode,
                settings_error=settings_error,
            )
            if with_client
            else None
        )
        self.deps = HealthDeps(
            library=self.library,
            data_dir=tmp_path,
            client=client.as_api() if client is not None else None,
            disk_usage=lambda _path: (10, 1, 8),
            which=lambda _name: None,
            settings=self.settings_store if with_settings_store else None,
        )


def _set(draft: Any, applied: CompanyApplied) -> None:
    draft.company_profile = applied


def _set_other_app(draft: Any) -> None:
    draft.proxy_bypass = ["other.example"]
    draft.default_resources = DefaultResources(cpus=1, memory="1g")


def _set_app(draft: Any, applied: CompanyApplied | None) -> None:
    if applied is None:
        return
    draft.proxy_bypass = list(applied.app.proxy_bypass or [])
    draft.default_resources = applied.app.default_resources


async def _check(deps: HealthDeps) -> Any:
    service = HealthService(deps, providers=[("company-profile", check_company_profile)])
    report = await service.health()
    return report.checks[0]


async def test_no_applied_profile_is_ok(tmp_path: Path) -> None:
    check = await _check(_Deps(tmp_path).deps)
    assert check.id == "company-profile"
    assert check.status == "ok"
    assert check.detail.code == "health.detail.company_profile_none"
    assert check.problem is None
    assert check.action is None


async def test_missing_settings_store_is_ok(tmp_path: Path) -> None:
    check = await _check(_Deps(tmp_path, with_settings_store=False).deps)
    assert check.status == "ok"
    assert check.detail.code == "health.detail.company_profile_none"


async def test_matching_profile_is_ok(tmp_path: Path) -> None:
    harness = _Deps(tmp_path, applied=_applied())
    check = await _check(harness.deps)
    assert check.status == "ok"
    assert check.detail.code == "health.detail.company_profile_ok"
    assert check.detail.params == {"title": PROFILE_TITLE, "version": PROFILE_VERSION}
    assert check.problem is None
    assert check.action is None


async def test_divergence_warns_with_action_and_fields(tmp_path: Path) -> None:
    harness = _Deps(
        tmp_path,
        applied=_applied(),
        entries=[
            _entry("proxy", "http://other.proxy.example:8080"),
            _entry("no_proxy", "other.example"),
            _entry("telemetry.disabled", False, type_="bool"),
        ],
        policy_mode="balanced",
        with_assets=False,
        app_settings_match=False,
    )
    # Запись о применении задана до app_settings_match: перезапишем совпадающие
    # с расходящимися приложением значения — проверяем оба вида расхождений.
    check = await _check(harness.deps)

    assert check.status == "warn"
    assert check.detail.code == "health.detail.company_profile_diverged"
    assert check.problem is not None
    assert check.problem.code == "health.problem.company_profile"
    fields = check.problem.params["fields"]
    assert isinstance(fields, str)
    assert fields.split(", ") == [
        CHANGE_SBX_PROXY,
        CHANGE_SBX_NO_PROXY,
        CHANGE_SBX_TELEMETRY,
        CHANGE_SBX_POLICY_MODE,
        CHANGE_APP_PROXY_BYPASS,
        CHANGE_APP_DEFAULT_RESOURCES,
        CHANGE_CERTIFICATES,
        CHANGE_PROVIDERS,
    ]
    assert check.action is not None
    assert check.action.code == "health.action.apply_company_profile"
    assert check.action.params == {"storeId": "corp"}


async def test_policy_mode_divergence_alone_warns(tmp_path: Path) -> None:
    harness = _Deps(tmp_path, applied=_applied(), policy_mode="allow-all")
    check = await _check(harness.deps)
    assert check.status == "warn"
    assert check.problem is not None
    assert check.problem.params["fields"] == CHANGE_SBX_POLICY_MODE
    assert check.action is not None
    assert check.action.params["storeId"] == "corp"


async def test_app_divergence_alone_warns(tmp_path: Path) -> None:
    harness = _Deps(tmp_path, applied=_applied(), app_settings_match=False)
    check = await _check(harness.deps)
    assert check.status == "warn"
    assert check.problem is not None
    assert check.problem.params["fields"] == (
        f"{CHANGE_APP_PROXY_BYPASS}, {CHANGE_APP_DEFAULT_RESOURCES}"
    )


async def test_missing_certificate_and_provider_warn(tmp_path: Path) -> None:
    harness = _Deps(tmp_path, applied=_applied(), with_assets=False)
    check = await _check(harness.deps)
    assert check.status == "warn"
    assert check.problem is not None
    assert check.problem.params["fields"] == f"{CHANGE_CERTIFICATES}, {CHANGE_PROVIDERS}"


async def test_sbx_record_without_client_is_unknown(tmp_path: Path) -> None:
    harness = _Deps(tmp_path, applied=_applied(), with_client=False)
    check = await _check(harness.deps)
    assert check.status == "unknown"
    assert check.detail.code == "health.check.no_sbx"
    assert check.action is None


async def test_app_only_record_is_checked_without_client(tmp_path: Path) -> None:
    harness = _Deps(tmp_path, applied=_applied(with_sbx=False), with_client=False)
    check = await _check(harness.deps)
    assert check.status == "ok"
    assert check.detail.code == "health.detail.company_profile_ok"


async def test_read_failure_is_unknown(tmp_path: Path) -> None:
    harness = _Deps(
        tmp_path,
        applied=_applied(),
        settings_error=SbxError("sbx.command_failed", {"args": ["settings", "ls"]}, "failed"),
    )
    check = await _check(harness.deps)
    assert check.status == "unknown"
    assert check.detail.code == "health.check.failed"
    assert check.detail.params.get("reason") == "unavailable"
