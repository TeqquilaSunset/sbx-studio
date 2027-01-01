"""Профиль компании в хранилище: чтение, предпросмотр и применение (5.12, FR-REG-14, T-3.14.16).

Артефакт профиля — обычный OCI-манифест образа в репозитории
`<namespace>/sbx-studio-company-profile` того же docker-хранилища, что и
выпуски (`registry.oci.OciRegistryClient.fetch_company_profile`). Файловые
хранилища профиль не поддерживают — `store.kind_unsupported`.

- `summary` — сведения о профиле в хранилище (`found`, название, версия,
  дата, digest манифеста) для показа «профиль есть»;
- `preview` — предпросмотр «что изменится» без изменений: по каждому
  заданному в профиле параметру текущее значение, значение профиля и признак
  изменения; `applied` — совпадает ли запись о применении (storeId+version+
  digest); блок `stores[]` информативный и в изменения не входит;
- `submit_apply` — операция `company.apply` (202): шаги `profile` → `sbx` →
  `app` → `certificates` → `providers` → `applied`. Настройки `sbx`
  выставляются через `settings set` с проверкой чтением (уже равные значения
  пропускаются, режим политики — `policy init`, если политика ещё не
  инициализирована; смена инициализированного режима требует сброса с
  перезапуском демона и не выполняется — `company.policy_mode_conflict`).
  Сертификаты и провайдеры создаются только недостающие, существующие не
  перезаписываются. Перезапуск демона не выполняется автоматически: если
  настройка его требует, это отмечается в итоге операции. При сбое на середине
  применённое остаётся, а запись `Settings.company_profile` не пишется —
  «Доктор» показывает расхождение с прежним применённым профилем.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, cast

from pydantic import Field, JsonValue

from sbx_studio.company.compare import (
    CHANGE_APP_DEFAULT_RESOURCES,
    CHANGE_APP_PROXY_BYPASS,
    CHANGE_CERTIFICATES,
    CHANGE_PROVIDERS,
    CHANGE_SBX_NO_PROXY,
    CHANGE_SBX_POLICY_MODE,
    CHANGE_SBX_PROXY,
    CHANGE_SBX_TELEMETRY,
    join_no_proxy,
    policy_mode_from_report,
    setting_text,
    split_no_proxy,
    telemetry_enabled,
)
from sbx_studio.company.models import CompanyProfile
from sbx_studio.company.profile import PROFILE_INVALID_CODE, parse_company_profile
from sbx_studio.diagnostics.health import HealthService
from sbx_studio.diagnostics.policy_mode import NOT_INITIALIZED, UNKNOWN
from sbx_studio.diagnostics.sbx_settings import (
    APPLY_FAILED_CODE,
    LOCKED_CODE,
    LOCKED_SOURCES,
    TABLE_UNAVAILABLE_CODE,
    UNKNOWN_KEY_CODE,
    VERIFY_MISMATCH_CODE,
    SbxSettingsService,
    mask_credentials_text,
)
from sbx_studio.library.models import ImageResources, Store
from sbx_studio.library.service import Library, LibraryService
from sbx_studio.ops.engine import OperationContext, OperationEngine
from sbx_studio.ops.models import LogLevel, Operation
from sbx_studio.ops.models import StepStatus as OpStepStatus
from sbx_studio.pipeline.runtime import call_cli, checkpoint
from sbx_studio.platform.credentials import CredentialStore, registry_password_key
from sbx_studio.registry.oci import CompanyProfileArtifact
from sbx_studio.registry.runtime import build_store_client, scrub_error, store_ca_file
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import SettingEntry
from sbx_studio.sbx.commands.setup import format_setting_value, settings_set_requires_restart
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.models import CamelModel, utcnow
from sbx_studio.shared.problems import CodeError, ErrorBody, Issue
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.shared.text import Localized, Params
from sbx_studio.store.settings import (
    AppliedAppSettings,
    AppliedSbxSettings,
    CompanyApplied,
    DefaultResources,
    SettingsStore,
)

#: Коды ошибок службы (переводы — в словарях интерфейса, `common`).
PROFILE_NOT_FOUND_CODE = "company.profile_not_found"
POLICY_MODE_CONFLICT_CODE = "company.policy_mode_conflict"

#: Коды заголовков операции и шагов `company.apply` (словарь `operations`).
APPLY_TITLE_CODE = "op.company.apply"
APPLY_STEPS: tuple[str, ...] = (
    "profile",
    "sbx",
    "app",
    "certificates",
    "providers",
    "applied",
)
STEP_TITLES: dict[str, str] = {
    "profile": "step.company.profile",
    "sbx": "step.company.sbx",
    "app": "step.company.app",
    "certificates": "step.company.certificates",
    "providers": "step.company.providers",
    "applied": "step.company.applied",
}

#: Ошибки CLI, которые не оборачиваются в коды операции (демо-отказ и отмена).
_CLI_PASSTHROUGH_CODES = frozenset({"sbx.demo_no_record", "sbx.cancelled"})

CompanyClientFactory = Callable[[Store, str | None, Path | None], Any]


class CompanyProfileSummary(CamelModel):
    """Сведения о профиле компании в хранилище (`GET .../company-profile`).

    `found=False` — профиля в хранилище нет (`digest`, `title`, `version`,
    `updatedAt` пусты), это не ошибка.
    """

    found: bool
    title: str | None = None
    version: str | None = None
    updated_at: str | None = None
    digest: str | None = None


class CompanyChange(CamelModel):
    """Одно изменение предпросмотра профиля компании (SC-35).

    `id` — стабильный код (`sbx.proxy`, `sbx.noProxy`, `sbx.telemetry`,
    `sbx.policyMode`, `app.proxyBypass`, `app.defaultResources`,
    `certificates`, `providers`); `current` и `target` — JSON-значения
    (наборы — списки, сертификаты и провайдеры — имена и идентификаторы);
    `changed` — изменится ли значение при применении.
    """

    id: str
    current: JsonValue = None
    target: JsonValue = None
    changed: bool = False


class CompanyApplyPreview(CamelModel):
    """Предпросмотр применения профиля компании (`GET .../preview`).

    `applied` — уже применён ли именно этот профиль (совпадают `storeId`,
    `version` и `digest` записи `Settings.companyProfile`). `stores[]` профиля
    в `changes` не входят: подключение хранилищ не выполняется.
    """

    found: bool
    store_id: str
    title: str | None = None
    version: str | None = None
    updated_at: str | None = None
    digest: str | None = None
    changes: list[CompanyChange] = Field(default_factory=list)
    applied: bool = False


@dataclass(frozen=True, slots=True)
class _ReadProfile:
    """Прочитанный и проверенный профиль с digest манифеста."""

    profile: CompanyProfile
    digest: str


@dataclass
class _CertificateResult:
    created: list[str] = field(default_factory=list)
    existing: list[str] = field(default_factory=list)
    different: list[str] = field(default_factory=list)

    def detail(self) -> dict[str, JsonValue]:
        return {
            "created": list(self.created),
            "existing": list(self.existing),
            "different": list(self.different),
        }


@dataclass
class _ProviderResult:
    created: list[str] = field(default_factory=list)
    existing: list[str] = field(default_factory=list)

    def detail(self) -> dict[str, JsonValue]:
        return {"created": list(self.created), "existing": list(self.existing)}


class CompanyProfileService:
    """Чтение профиля компании из хранилища, предпросмотр и операция `company.apply`."""

    def __init__(
        self,
        library: LibraryService,
        settings: SettingsStore,
        *,
        client: SbxApi | None = None,
        sbx_settings: SbxSettingsService | None = None,
        engine: OperationEngine | None = None,
        health: HealthService | None = None,
        credentials: CredentialStore | None = None,
        scrubber: SecretScrubber | None = None,
        client_factory: CompanyClientFactory | None = None,
        demo: bool = False,
    ) -> None:
        self._library = library
        self._settings = settings
        self._client = client
        self._sbx_settings = sbx_settings
        self._engine = engine
        self._health = health
        self._credentials = credentials
        self._scrubber = scrubber if scrubber is not None else SecretScrubber()
        self._client_factory = client_factory
        self._demo = demo

    # --- чтение (T-3.14.16) --------------------------------------------------

    async def summary(self, store_id: str) -> CompanyProfileSummary:
        """Сведения о профиле в хранилище: `found`, название, версия, дата, digest."""
        self._ensure_not_demo("company profile")
        bound = await asyncio.to_thread(self._library.current)
        store = await asyncio.to_thread(self._read_store, bound, store_id)
        self._require_oci(store)
        read = await self._read_profile(bound, store, store_id)
        if read is None:
            return CompanyProfileSummary(found=False)
        profile = read.profile
        return CompanyProfileSummary(
            found=True,
            title=profile.title,
            version=profile.version,
            updated_at=profile.updated_at,
            digest=read.digest,
        )

    async def preview(self, store_id: str) -> CompanyApplyPreview:
        """Предпросмотр «что изменится»: ничего не меняет и не пишет в библиотеку."""
        self._ensure_not_demo("company preview")
        bound = await asyncio.to_thread(self._library.current)
        store = await asyncio.to_thread(self._read_store, bound, store_id)
        self._require_oci(store)
        read = await self._read_profile(bound, store, store_id)
        if read is None:
            return CompanyApplyPreview(found=False, store_id=store_id, applied=False)
        profile = read.profile
        current_settings = self._settings.data
        changes = await self._preview_changes(bound, store, profile, current_settings)
        applied_record = current_settings.company_profile
        applied = (
            applied_record is not None
            and applied_record.store_id == store_id
            and applied_record.version == profile.version
            and applied_record.digest == read.digest
        )
        return CompanyApplyPreview(
            found=True,
            store_id=store_id,
            title=profile.title,
            version=profile.version,
            updated_at=profile.updated_at,
            digest=read.digest,
            changes=changes,
            applied=applied,
        )

    async def _preview_changes(
        self,
        bound: Library,
        store: Store,
        profile: CompanyProfile,
        current_settings: Any,
    ) -> list[CompanyChange]:
        sbx = profile.sbx
        needs_entries = sbx.proxy is not None or bool(sbx.no_proxy) or sbx.telemetry is not None
        entries = await self._current_sbx_entries() if needs_entries else {}
        policy_mode = await self._current_policy_mode() if sbx.policy_mode is not None else None
        changes: list[CompanyChange] = []
        if sbx.proxy is not None:
            current = setting_text(entries.get("proxy"))
            changes.append(
                CompanyChange(
                    id=CHANGE_SBX_PROXY,
                    current=current,
                    target=sbx.proxy,
                    changed=current != sbx.proxy,
                )
            )
        if sbx.no_proxy:
            current_list = split_no_proxy(setting_text(entries.get("no_proxy")))
            target_list = list(sbx.no_proxy)
            changes.append(
                CompanyChange(
                    id=CHANGE_SBX_NO_PROXY,
                    current=cast(JsonValue, current_list),
                    target=cast(JsonValue, target_list),
                    changed=current_list != target_list,
                )
            )
        if sbx.telemetry is not None:
            current_enabled = telemetry_enabled(entries.get("telemetry.disabled"))
            changes.append(
                CompanyChange(
                    id=CHANGE_SBX_TELEMETRY,
                    current=current_enabled,
                    target=sbx.telemetry,
                    changed=current_enabled != sbx.telemetry,
                )
            )
        if sbx.policy_mode is not None:
            changes.append(
                CompanyChange(
                    id=CHANGE_SBX_POLICY_MODE,
                    current=policy_mode,
                    target=sbx.policy_mode,
                    changed=policy_mode != sbx.policy_mode,
                )
            )
        app = profile.app
        if app.proxy_bypass:
            current_bypass = list(current_settings.proxy_bypass)
            target_bypass = list(app.proxy_bypass)
            changes.append(
                CompanyChange(
                    id=CHANGE_APP_PROXY_BYPASS,
                    current=cast(JsonValue, current_bypass),
                    target=cast(JsonValue, target_bypass),
                    changed=current_bypass != target_bypass,
                )
            )
        if app.default_resources is not None:
            current_resources = _resources_json(current_settings.default_resources)
            target_resources = _resources_json(_to_default_resources(app.default_resources))
            changes.append(
                CompanyChange(
                    id=CHANGE_APP_DEFAULT_RESOURCES,
                    current=current_resources,
                    target=target_resources,
                    changed=current_resources != target_resources,
                )
            )
        if profile.certificates:
            target_names = _unique([cert.name for cert in profile.certificates])
            existing = [name for name in target_names if _certificate_exists(bound, name)]
            changes.append(
                CompanyChange(
                    id=CHANGE_CERTIFICATES,
                    current=cast(JsonValue, existing),
                    target=cast(JsonValue, target_names),
                    changed=existing != target_names,
                )
            )
        if profile.providers:
            target_ids = _unique([provider.id for provider in profile.providers])
            existing_ids = [pid for pid in target_ids if _provider_exists(bound, pid)]
            changes.append(
                CompanyChange(
                    id=CHANGE_PROVIDERS,
                    current=cast(JsonValue, existing_ids),
                    target=cast(JsonValue, target_ids),
                    changed=existing_ids != target_ids,
                )
            )
        return changes

    # --- применение (операция company.apply) ---------------------------------

    async def submit_apply(self, store_id: str) -> Operation:
        """Подаёт операцию `company.apply`; демо-режим — `system.demo` (409)."""
        self._ensure_not_demo("company profile apply")
        if self._engine is None:
            raise RuntimeError("operation engine is not configured")
        if self._client is None:
            raise _no_sbx()
        store = await asyncio.to_thread(self._current_store, store_id)
        engine = self._engine
        return engine.submit(
            lambda ctx: _run_apply(ctx, self, store_id),
            type="company.apply",
            title=Localized(code=APPLY_TITLE_CODE, params={"store": store.title}),
            object=store_id,
            cancellable=True,
        )

    # --- общее чтение --------------------------------------------------------

    def _current_store(self, store_id: str) -> Store:
        bound = self._library.current()
        store = self._read_store(bound, store_id)
        self._require_oci(store)
        return store

    async def _read_profile(
        self, bound: Library, store: Store, store_id: str
    ) -> _ReadProfile | None:
        """Читает артефакт профиля из OCI-хранилища и разбирает YAML; нет профиля — `None`."""
        password = self._password_for(store_id, store)
        ca_file = store_ca_file(bound, store)
        registered = bool(password and self._scrubber.register(password))
        client: Any = None
        try:
            try:
                client = self._make_client(store, password, ca_file)
                fetch = getattr(client, "fetch_company_profile", None)
                if not callable(fetch):
                    raise _profile_invalid("registry client cannot read company profiles")
                artifact: CompanyProfileArtifact | None = await fetch(namespace=store.namespace)
            except CodeError as error:
                raise scrub_error(error, self._scrubber) from error
        finally:
            if client is not None:
                close = getattr(client, "aclose", None)
                if callable(close):
                    with contextlib.suppress(Exception):
                        await close()
            if registered and password:
                self._scrubber.forget(password)
        if artifact is None:
            return None
        try:
            profile = parse_company_profile(artifact.text)
        except CodeError as error:
            raise scrub_error(error, self._scrubber) from error
        return _ReadProfile(profile=profile, digest=artifact.digest)

    def _make_client(self, store: Store, password: str | None, ca_file: Path | None) -> Any:
        if self._client_factory is not None:
            return self._client_factory(store, password, ca_file)
        return build_store_client(
            store, password=password, ca_file=ca_file, scrubber=self._scrubber
        )

    def _password_for(self, store_id: str, store: Store) -> str | None:
        if store.auth.method == "anonymous":
            return None
        credentials = self._credentials
        if credentials is None:
            raise _credential_failed(None)
        try:
            if not credentials.available():
                raise _credential_failed(None)
            return credentials.get(registry_password_key(store_id))
        except CodeError:
            raise
        except Exception as error:
            raise _credential_failed(error) from error

    async def _current_sbx_entries(self) -> dict[str, object]:
        """Текущие строки таблицы `sbx` для предпросмотра."""
        if self._sbx_settings is not None:
            table = await asyncio.to_thread(self._sbx_settings.table)
            return {row.key: row for row in table.entries}
        if self._client is None:
            raise _no_sbx()
        try:
            entries = await asyncio.to_thread(self._client.settings_list)
        except SbxError as error:
            raise _table_unavailable(error) from error
        return {entry.key: entry for entry in entries}

    async def _current_policy_mode(self) -> str | None:
        if self._client is None:
            return None
        try:
            report = await asyncio.to_thread(self._client.diagnose)
        except SbxError:
            return None
        return policy_mode_from_report(report)

    def _ensure_not_demo(self, action: str) -> None:
        if self._demo:
            raise CodeError(
                ErrorBody(
                    code="system.demo",
                    params={"action": action},
                    technical=f"company action {action} is unavailable in demo mode",
                )
            )

    @staticmethod
    def _read_store(bound: Library, store_id: str) -> Store:
        try:
            document = bound.read_document("store", store_id)
        except CodeError as error:
            if error.body.code == "file.not_found":
                raise _store_not_found(store_id) from error
            raise
        return cast(Store, document.model)

    @staticmethod
    def _require_oci(store: Store) -> None:
        if store.kind != "oci":
            raise _kind_unsupported(store.kind)


# --- обработчик операции company.apply -----------------------------------------


async def _run_apply(ctx: OperationContext, service: CompanyProfileService, store_id: str) -> None:
    """Шаги `profile` → `sbx` → `app` → `certificates` → `providers` → `applied`."""
    bound = await asyncio.to_thread(service._library.current)

    # 1. Чтение профиля из хранилища.
    await checkpoint(ctx)
    _set_step(ctx, "profile", OpStepStatus.RUNNING)
    try:
        store = await asyncio.to_thread(CompanyProfileService._read_store, bound, store_id)
        CompanyProfileService._require_oci(store)
        read = await service._read_profile(bound, store, store_id)
    except CodeError as error:
        _set_step(ctx, "profile", OpStepStatus.FAILED)
        await ctx.log(
            f"company profile read failed: {error.body.technical or error.body.code}",
            LogLevel.ERROR,
        )
        raise
    if read is None:
        _set_step(ctx, "profile", OpStepStatus.FAILED)
        await ctx.log(f"company profile is not found in store {store_id}", LogLevel.ERROR)
        raise _profile_not_found(store_id)
    profile = read.profile
    _set_step(
        ctx,
        "profile",
        OpStepStatus.SUCCEEDED,
        {"title": profile.title, "version": profile.version, "digest": read.digest},
    )
    await ctx.log(
        f"company profile {profile.title!r} version {profile.version} loaded (digest {read.digest})"
    )

    # 2. Настройки sbx.
    applied_sbx = AppliedSbxSettings()
    requires_restart = False
    if not _sbx_specified(profile):
        _set_step(ctx, "sbx", OpStepStatus.SKIPPED)
    else:
        await checkpoint(ctx)
        _set_step(ctx, "sbx", OpStepStatus.RUNNING)
        try:
            applied_sbx, requires_restart = await _apply_sbx(ctx, service, profile)
        except CodeError as error:
            _set_step(ctx, "sbx", OpStepStatus.FAILED)
            await ctx.log(
                f"sbx settings apply failed: {error.body.technical or error.body.code}",
                LogLevel.ERROR,
            )
            raise
        _set_step(
            ctx,
            "sbx",
            OpStepStatus.SUCCEEDED,
            {"requiresRestart": requires_restart},
        )

    # 3. Настройки приложения.
    applied_app = AppliedAppSettings(
        proxy_bypass=list(profile.app.proxy_bypass) if profile.app.proxy_bypass else None,
        default_resources=(
            _to_default_resources(profile.app.default_resources)
            if profile.app.default_resources is not None
            else None
        ),
    )
    if not profile.app.proxy_bypass and profile.app.default_resources is None:
        _set_step(ctx, "app", OpStepStatus.SKIPPED)
    else:
        await checkpoint(ctx)
        _set_step(ctx, "app", OpStepStatus.RUNNING)
        try:
            app_detail = await _apply_app(ctx, service, profile)
        except CodeError as error:
            _set_step(ctx, "app", OpStepStatus.FAILED)
            await ctx.log(
                f"app settings apply failed: {error.body.technical or error.body.code}",
                LogLevel.ERROR,
            )
            raise
        _set_step(ctx, "app", OpStepStatus.SUCCEEDED, app_detail)

    # 4. Сертификаты удостоверяющих центров.
    certificate_names = _unique([cert.name for cert in profile.certificates])
    if not profile.certificates:
        _set_step(ctx, "certificates", OpStepStatus.SKIPPED)
    else:
        await checkpoint(ctx)
        _set_step(ctx, "certificates", OpStepStatus.RUNNING)
        try:
            certificates = await asyncio.to_thread(_write_certificates, bound, profile)
        except CodeError as error:
            _set_step(ctx, "certificates", OpStepStatus.FAILED)
            await ctx.log(
                f"certificates apply failed: {error.body.technical or error.body.code}",
                LogLevel.ERROR,
            )
            raise
        for name in certificates.different:
            await ctx.log(
                f"certificate {name} already exists with different content; kept as is",
                LogLevel.WARNING,
            )
        for name in certificates.created:
            await ctx.log(f"certificate {name} is added to the library")
        for name in certificates.existing:
            await ctx.log(f"certificate {name} already exists")
        _set_step(ctx, "certificates", OpStepStatus.SUCCEEDED, certificates.detail())

    # 5. Провайдеры облачных моделей.
    provider_ids = _unique([provider.id for provider in profile.providers])
    if not profile.providers:
        _set_step(ctx, "providers", OpStepStatus.SKIPPED)
    else:
        await checkpoint(ctx)
        _set_step(ctx, "providers", OpStepStatus.RUNNING)
        try:
            providers = await asyncio.to_thread(_write_providers, bound, profile)
        except CodeError as error:
            _set_step(ctx, "providers", OpStepStatus.FAILED)
            await ctx.log(
                f"providers apply failed: {error.body.technical or error.body.code}",
                LogLevel.ERROR,
            )
            raise
        for provider_id in providers.created:
            await ctx.log(f"provider {provider_id} is added to the library")
        for provider_id in providers.existing:
            await ctx.log(f"provider {provider_id} already exists")
        _set_step(ctx, "providers", OpStepStatus.SUCCEEDED, providers.detail())

    # 6. Запись о применении — только после успешного применения всего.
    await checkpoint(ctx)
    _set_step(ctx, "applied", OpStepStatus.RUNNING)
    record = CompanyApplied(
        store_id=store_id,
        title=profile.title,
        version=profile.version,
        digest=read.digest,
        applied_at=utcnow(),
        sbx=applied_sbx,
        app=applied_app,
        certificates=certificate_names,
        providers=provider_ids,
    )
    try:
        await asyncio.to_thread(
            service._settings.update,
            lambda draft: setattr(draft, "company_profile", record),
        )
    except Exception as error:
        _set_step(ctx, "applied", OpStepStatus.FAILED)
        await ctx.log(
            f"cannot save company profile record: {type(error).__name__}",
            LogLevel.ERROR,
        )
        raise
    if service._health is not None:
        service._health.invalidate()
    _set_step(
        ctx,
        "applied",
        OpStepStatus.SUCCEEDED,
        {
            "title": profile.title,
            "version": profile.version,
            "digest": read.digest,
            "requiresRestart": requires_restart,
        },
    )
    await ctx.log(
        f"company profile {profile.title!r} version {profile.version} is applied "
        f"(digest {read.digest})"
    )
    if requires_restart:
        await ctx.log(
            "daemon restart is required to apply some sbx settings; "
            "the daemon is not restarted automatically",
            LogLevel.WARNING,
        )


def _sbx_specified(profile: CompanyProfile) -> bool:
    sbx = profile.sbx
    return any(
        (
            sbx.proxy is not None,
            bool(sbx.no_proxy),
            sbx.telemetry is not None,
            sbx.policy_mode is not None,
        )
    )


async def _apply_sbx(
    ctx: OperationContext, service: CompanyProfileService, profile: CompanyProfile
) -> tuple[AppliedSbxSettings, bool]:
    client = service._client
    if client is None:
        raise _no_sbx()
    await asyncio.to_thread(_require_daemon, client)
    entries_list = await asyncio.to_thread(_settings_list, client)
    entries = {entry.key: entry for entry in entries_list}
    requires_restart = False
    sbx = profile.sbx
    applied = AppliedSbxSettings()
    if sbx.proxy is not None:
        _changed, restart = await _set_sbx_value(ctx, client, entries, "proxy", sbx.proxy)
        requires_restart = requires_restart or restart
        applied.proxy = sbx.proxy
    if sbx.no_proxy:
        joined = join_no_proxy(list(sbx.no_proxy))
        _changed, restart = await _set_sbx_value(ctx, client, entries, "no_proxy", joined)
        requires_restart = requires_restart or restart
        applied.no_proxy = list(sbx.no_proxy)
    if sbx.telemetry is not None:
        target_disabled = not sbx.telemetry
        _changed, restart = await _set_sbx_value(
            ctx, client, entries, "telemetry.disabled", target_disabled
        )
        requires_restart = requires_restart or restart
        applied.telemetry = sbx.telemetry
    if sbx.policy_mode is not None:
        await _apply_policy_mode(ctx, client, sbx.policy_mode)
        applied.policy_mode = sbx.policy_mode
    if service._health is not None:
        service._health.invalidate()
    return applied, requires_restart


async def _set_sbx_value(
    ctx: OperationContext,
    client: SbxApi,
    entries: Mapping[str, SettingEntry],
    key: str,
    target: str | bool,
) -> tuple[bool, bool]:
    """Выставляет настройку `sbx`, если значение отличается; (менялось ли, нужен ли перезапуск)."""
    entry = _find_entry(entries, key)
    target_text = target if isinstance(target, str) else _json_bool(target)
    if isinstance(target, str) and target:
        ctx.secret(target)
    shown = mask_credentials_text(target_text)[0]
    if _setting_matches(entry.type, target, entry.value):
        await ctx.log(f"setting {key} is already {shown}")
        return False, False
    if entry.source in LOCKED_SOURCES:
        raise CodeError(
            ErrorBody(
                code=LOCKED_CODE,
                params={"key": key, "source": entry.source},
                technical=f"setting {key} is locked by source {entry.source}",
            )
        )
    formatted = _cli_value(target, entry.type)
    await ctx.log(f"setting {key} differs; running sbx settings set {key} {shown}")
    try:
        output = await call_cli(ctx, client, client.settings_set, key, formatted)
    except SbxError as error:
        for line in error.body.output.splitlines():
            await ctx.log(line, LogLevel.ERROR)
        raise _apply_failed(key, error) from error
    for line in output.splitlines():
        if line.strip():
            await ctx.log(line)
    requires_restart = entry.requires_restart or settings_set_requires_restart(output)
    try:
        read = await asyncio.to_thread(client.settings_get, key)
    except SbxError as error:
        raise _apply_failed(key, error) from error
    if not _setting_matches(entry.type, target, read.value):
        expected, _ = mask_credentials_value_text(target)
        actual, _ = mask_credentials_value_text(read.value)
        if actual:
            ctx.secret(actual)
        await ctx.log(
            f"setting {key} is not applied: expected {expected}, got {actual}",
            LogLevel.ERROR,
        )
        raise CodeError(
            ErrorBody(
                code=VERIFY_MISMATCH_CODE,
                params={"key": key, "expected": expected, "actual": actual},
                technical=f"setting {key} value read back differs from the written value",
            )
        )
    await ctx.log(f"setting {key} is applied")
    return True, requires_restart


async def _apply_policy_mode(ctx: OperationContext, client: SbxApi, target: str) -> None:
    """Режим глобальной политики: равный — пропуск, не инициализирован — `policy init`."""
    try:
        report = await asyncio.to_thread(client.diagnose)
    except SbxError as error:
        raise _policy_init_failed(target, error) from error
    current = policy_mode_from_report(report)
    if current == target:
        await ctx.log(f"global network policy mode is already {target}")
        return
    if current not in (None, NOT_INITIALIZED, UNKNOWN):
        await ctx.log(
            f"global network policy is {current}, profile requires {target}; "
            "changing the mode requires a policy reset and daemon restart, "
            "which is not performed automatically",
            LogLevel.ERROR,
        )
        raise CodeError(
            ErrorBody(
                code=POLICY_MODE_CONFLICT_CODE,
                params={"current": current, "target": target},
                technical=(
                    f"global network policy mode is {current}, not {target}; "
                    "a policy reset is required"
                ),
            )
        )
    await checkpoint(ctx)
    await ctx.log(f"running sbx policy init {target}")
    try:
        output = await call_cli(ctx, client, client.policy_init, target)
    except SbxError as error:
        for line in error.body.output.splitlines():
            await ctx.log(line, LogLevel.ERROR)
        raise _policy_init_failed(target, error) from error
    for line in output.splitlines():
        if line.strip():
            await ctx.log(line)
    try:
        verify = await asyncio.to_thread(client.diagnose)
    except SbxError as error:
        raise _policy_init_failed(target, error) from error
    verified = policy_mode_from_report(verify)
    if verified != target:
        await ctx.log(
            f"policy verification failed: expected {target}, got {verified}",
            LogLevel.ERROR,
        )
        raise _policy_init_failed(target, None, verified=verified)
    await ctx.log(f"global network policy is {target}")


async def _apply_app(
    ctx: OperationContext, service: CompanyProfileService, profile: CompanyProfile
) -> Params:
    """Настройки приложения: `proxyBypass` и `defaultResources` через `SettingsStore.update`."""
    applied: list[JsonValue] = []
    already: list[JsonValue] = []
    current_settings = service._settings.data
    if profile.app.proxy_bypass:
        target = list(profile.app.proxy_bypass)
        if list(current_settings.proxy_bypass) == target:
            already.append(CHANGE_APP_PROXY_BYPASS)
            await ctx.log("app proxy bypass is already configured")
        else:
            await asyncio.to_thread(
                service._settings.update,
                lambda draft: setattr(draft, "proxy_bypass", target),
            )
            applied.append(CHANGE_APP_PROXY_BYPASS)
            await ctx.log("app proxy bypass is updated")
    if profile.app.default_resources is not None:
        target_resources = _to_default_resources(profile.app.default_resources)
        current_resources = current_settings.default_resources
        same = (
            current_resources is not None
            and current_resources.cpus == target_resources.cpus
            and current_resources.memory == target_resources.memory
        )
        if same:
            already.append(CHANGE_APP_DEFAULT_RESOURCES)
            await ctx.log("default resources are already configured")
        else:
            await asyncio.to_thread(
                service._settings.update,
                lambda draft: setattr(draft, "default_resources", target_resources),
            )
            applied.append(CHANGE_APP_DEFAULT_RESOURCES)
            await ctx.log("default resources are updated")
    return {"applied": applied, "already": already}


def _write_certificates(bound: Library, profile: CompanyProfile) -> _CertificateResult:
    """Создаёт недостающие `certs/<имя>.pem`; существующие файлы не перезаписываются."""
    result = _CertificateResult()
    seen: set[str] = set()
    for certificate in profile.certificates:
        if certificate.name in seen:
            continue
        seen.add(certificate.name)
        data = certificate.pem.encode("utf-8")
        path = bound.certificate_path(certificate.name)
        if path.is_file():
            try:
                current = path.read_bytes()
            except OSError as error:
                raise _asset_write_failed(
                    f"certs/{certificate.name}.pem", type(error).__name__
                ) from error
            if current == data:
                result.existing.append(certificate.name)
            else:
                result.different.append(certificate.name)
            continue
        try:
            bound.write_certificate(certificate.name, data)
        except CodeError:
            raise
        except OSError as error:
            raise _asset_write_failed(
                f"certs/{certificate.name}.pem", type(error).__name__
            ) from error
        result.created.append(certificate.name)
    return result


def _write_providers(bound: Library, profile: CompanyProfile) -> _ProviderResult:
    """Создаёт недостающие `providers/<id>.yaml`; существующие файлы не перезаписываются."""
    result = _ProviderResult()
    seen: set[str] = set()
    for provider in profile.providers:
        if provider.id in seen:
            continue
        seen.add(provider.id)
        try:
            bound.read_document("provider", provider.id, check_changes=False)
        except CodeError as error:
            if error.body.code == "file.not_found":
                pass
            elif error.body.code in ("file.invalid", "file.unreadable"):
                result.existing.append(provider.id)
                continue
            else:
                raise
        else:
            result.existing.append(provider.id)
            continue
        data = provider.model_dump(by_alias=True, exclude_none=True, exclude={"id"})
        try:
            bound.write_document("provider", provider.id, data, None)
        except CodeError as error:
            if error.body.code == "library.file_changed":
                result.existing.append(provider.id)
                continue
            raise
        result.created.append(provider.id)
    return result


def _set_step(
    ctx: OperationContext,
    step_id: str,
    status: OpStepStatus,
    detail: Params | None = None,
) -> None:
    ctx.step(step_id, Localized(code=STEP_TITLES[step_id]), status, detail)


# --- помощники настроек sbx ----------------------------------------------------


def _require_daemon(client: SbxApi) -> None:
    """Команды настроек поднимают остановленный демон сами — здесь без автозапуска (10.49)."""
    try:
        version = client.version()
    except SbxError as error:
        raise CodeError(
            ErrorBody(
                code="daemon.not_running",
                technical=error.body.technical or "daemon state is unknown",
            )
        ) from error
    if version.server.state != "running":
        raise CodeError(
            ErrorBody(
                code="daemon.not_running",
                params={"state": version.server.state},
                technical=f"daemon is not running (state: {version.server.state})",
            )
        )


def _settings_list(client: SbxApi) -> list[SettingEntry]:
    try:
        return client.settings_list()
    except SbxError as error:
        raise _table_unavailable(error) from error


def _find_entry(entries: Mapping[str, SettingEntry], key: str) -> SettingEntry:
    entry = entries.get(key)
    if entry is None:
        raise CodeError(
            ErrorBody(
                code=UNKNOWN_KEY_CODE,
                params={"key": key},
                technical=f"setting {key} is not known to the installed sbx",
            )
        )
    return entry


def _as_bool(value: object) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in ("true", "false"):
            return lowered == "true"
    return None


def _as_number(value: object) -> float | None:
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


def _normalized_json(value: object) -> object:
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


def _setting_matches(setting_type: str, expected: object, actual: object) -> bool:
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


def _cli_value(value: str | bool, setting_type: str) -> str:
    if isinstance(value, bool):
        return format_setting_value(value)
    if setting_type in ("json", "unknown"):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return value


def _json_bool(value: bool) -> str:
    return "true" if value else "false"


def mask_credentials_value_text(value: object) -> tuple[str, bool]:
    """Значение для журнала и параметров ошибки: учётные данные в адресах скрыты."""
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    if isinstance(value, str):
        return mask_credentials_text(value)
    masked, changed = mask_credentials_text(text)
    return masked, changed


def _apply_failed(key: str, error: SbxError) -> CodeError:
    return CodeError(
        ErrorBody(
            code=APPLY_FAILED_CODE,
            params={"key": key, "exitCode": error.exit_code if error.exit_code is not None else 0},
            technical=error.body.technical or "sbx settings set failed",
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


def _policy_init_failed(
    mode: str, error: SbxError | None, *, verified: str | None = None
) -> CodeError:
    if error is not None and error.body.code in _CLI_PASSTHROUGH_CODES:
        return error
    exit_code = error.exit_code if error is not None and error.exit_code is not None else 0
    if error is not None:
        technical = error.body.technical or "sbx policy init failed"
        output = error.body.output
    else:
        technical = f"global network policy after init is {verified}, expected {mode}"
        output = ""
    return CodeError(
        ErrorBody(
            code="network.policy_init_failed",
            params={"mode": mode, "exitCode": exit_code, "verified": verified},
            technical=technical,
            output=output,
        )
    )


def _no_sbx() -> CodeError:
    return CodeError(ErrorBody(code="system.no_sbx", technical="sbx client is unavailable"))


def _store_not_found(store_id: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.not_found",
            params={"value": store_id},
            technical=f"store {store_id} not found in library",
        )
    )


def _kind_unsupported(kind: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="store.kind_unsupported",
            params={"kind": kind},
            technical=f"company profile is supported only for OCI stores, got kind={kind}",
        )
    )


def _credential_failed(error: BaseException | None) -> CodeError:
    if isinstance(error, CodeError):
        reason = error.body.code
    elif error is not None:
        reason = type(error).__name__
    else:
        reason = "unavailable"
    return CodeError(
        ErrorBody(
            code="store.credential_failed",
            technical=f"store credential os failed: {reason}",
            hints=["store.hint.credential_failed"],
        )
    )


def _profile_not_found(store_id: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code=PROFILE_NOT_FOUND_CODE,
            params={"store": store_id},
            technical=f"company profile is not found in store {store_id}",
        )
    )


def _profile_invalid(technical: str) -> CodeError:
    return CodeError(ErrorBody(code=PROFILE_INVALID_CODE, technical=technical))


def _asset_write_failed(file: str, reason: str) -> CodeError:
    return CodeError(
        ErrorBody(
            code="library.validation_failed",
            params={"file": file},
            details=[Issue(file=file, code="file.unreadable", params={"file": file})],
            technical=f"cannot write company profile asset {file}: {reason}",
        )
    )


# --- помощники значений --------------------------------------------------------


def _unique(values: list[str]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for value in values:
        if value not in seen:
            seen.add(value)
            result.append(value)
    return result


def _to_default_resources(resources: ImageResources) -> DefaultResources:
    return DefaultResources(cpus=resources.cpus, memory=resources.memory)


def _resources_json(resources: DefaultResources | None) -> JsonValue:
    if resources is None:
        return None
    return cast(JsonValue, resources.model_dump(by_alias=True, exclude_none=True))


def _certificate_exists(bound: Library, name: str) -> bool:
    try:
        return bound.certificate_path(name).is_file()
    except CodeError:
        return False


def _provider_exists(bound: Library, provider_id: str) -> bool:
    try:
        bound.read_document("provider", provider_id, check_changes=False)
    except CodeError as error:
        if error.body.code == "file.not_found":
            return False
        return error.body.code in ("file.invalid", "file.unreadable")
    except OSError:
        return False
    return True


__all__ = [
    "APPLY_STEPS",
    "APPLY_TITLE_CODE",
    "POLICY_MODE_CONFLICT_CODE",
    "PROFILE_NOT_FOUND_CODE",
    "STEP_TITLES",
    "CompanyApplyPreview",
    "CompanyChange",
    "CompanyClientFactory",
    "CompanyProfileService",
    "CompanyProfileSummary",
]
