"""Профиль компании: сводка, предпросмотр и операция `company.apply` (T-3.14.16).

Поддельный клиент `sbx` хранит таблицу настроек в памяти и записывает вызовы;
поддельный OCI-клиент отдаёт заданный артефакт профиля. Библиотека и
настройки приложения — настоящие (временный каталог).
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.company.service import APPLY_STEPS, CompanyProfileService
from sbx_studio.diagnostics.health import HealthService
from sbx_studio.library.service import LibraryService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.models import OperationStatus
from sbx_studio.registry.oci import CompanyProfileArtifact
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
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import (
    AppliedSbxSettings,
    CompanyApplied,
    DefaultResources,
    SettingsStore,
)
from unit.distribution.fakes import make_engine

REPO_ROOT = Path(__file__).resolve().parents[4]
SAMPLE_PROFILE = REPO_ROOT / "fixtures" / "company-profile" / "company-profile.yaml"
DIGEST = "sha256:" + "a" * 64

PROFILE_WITHOUT_ASSETS = """\
schema: 1
title: Минимальный профиль
version: "2027.02"
sbx:
  proxy: http://proxy.corp.example:8080
  noProxy:
    - nexus.corp.example
    - "*.corp.example"
  telemetry: false
  policyMode: deny-all
app:
  proxyBypass:
    - nexus.corp.example
  defaultResources:
    cpus: 2
    memory: 4g
"""

MINIMAL_PROFILE = """\
schema: 1
title: Пустой профиль
version: "1.0"
"""


# --- поддельный sbx ------------------------------------------------------------


def _entry(
    key: str,
    value: Any,
    *,
    type_: str = "string",
    source: str = "default",
    requires_restart: bool = False,
) -> SettingEntry:
    return SettingEntry(
        key=key,
        value=value,
        source=source,
        default=value,
        type=type_,
        requires_restart=requires_restart,
    )


def _entries() -> list[SettingEntry]:
    return [
        _entry("proxy", "", requires_restart=True),
        _entry("no_proxy", "", requires_restart=True),
        _entry("telemetry.disabled", False, type_="bool", requires_restart=True),
    ]


def _value_of_type(setting_type: str, raw: str) -> Any:
    if setting_type == "bool":
        return raw == "true"
    if setting_type == "int":
        return int(raw)
    if setting_type == "float":
        return float(raw)
    if setting_type in ("json", "unknown"):
        return json.loads(raw)
    return raw


class _SbxStub:
    """Подделка `SbxApi`: таблица настроек, режим политики и журнал вызовов."""

    def __init__(
        self,
        entries: list[SettingEntry] | None = None,
        *,
        policy_mode: str = "not_initialized",
        running: bool = True,
        set_error_key: str | None = None,
        ignore_set: bool = False,
    ) -> None:
        self.entries = entries if entries is not None else _entries()
        self.policy_mode = policy_mode
        self.running = running
        self.set_error_key = set_error_key
        self.ignore_set = ignore_set
        self.calls: list[list[str]] = []

    def version(self, *, on_output: Any = None) -> VersionInfo:
        state = "running" if self.running else "stopped"
        return VersionInfo(
            client=ClientVersion(version="v0.57.0"),
            server=ServerVersion(state=state, version="v0.57.0"),
        )

    def settings_list(self, *, on_output: Any = None) -> list[SettingEntry]:
        self.calls.append(["settings", "ls"])
        return self.entries

    def settings_get(self, key: str, *, on_output: Any = None) -> SettingEntry:
        self.calls.append(["settings", "get", key])
        for entry in self.entries:
            if entry.key == key:
                return entry
        raise SbxError("sbx.parse_failed", {"args": ["settings", "get", key]}, "no such setting")

    def settings_set(
        self, key: str, value: str | bool | int | float, *, on_output: Any = None
    ) -> str:
        self.calls.append(["settings", "set", key, str(value)])
        if key == self.set_error_key:
            raise SbxError(
                "sbx.command_failed",
                {"args": ["settings", "set", key]},
                "settings set failed",
                raw="error: rejected by policy",
                exit_code=1,
            )
        if not self.ignore_set:
            for entry in self.entries:
                if entry.key == key:
                    entry.value = _value_of_type(entry.type, str(value))
        return ""

    def policy_init(self, mode: str, *, on_output: Any = None) -> str:
        self.calls.append(["policy", "init", mode])
        self.policy_mode = mode
        return f"Initialized global network policy {mode}"

    def diagnose(self, *, on_output: Any = None) -> DiagnoseReport:
        self.calls.append(["diagnose"])
        message = (
            "not initialized"
            if self.policy_mode == "not_initialized"
            else f"initialized ({self.policy_mode})"
        )
        return DiagnoseReport(
            checks=[
                DiagnoseCheck(
                    id="global-network-policy",
                    name="Global network policy",
                    status="pass" if self.policy_mode != "not_initialized" else "warn",
                    message=message,
                )
            ]
        )

    def cancel_active(self) -> int:
        return 0

    def as_api(self) -> SbxApi:
        return cast(SbxApi, self)


class _ProfileClient:
    """Поддельный клиент реестра: отдаёт заданный артефакт профиля либо ошибку."""

    def __init__(self, text: str | None, *, digest: str = DIGEST, error: Exception | None = None):
        self.text = text
        self.digest = digest
        self.error = error
        self.namespaces: list[str | None] = []
        self.closed = False

    async def fetch_company_profile(self, namespace: str | None = None) -> Any:
        self.namespaces.append(namespace)
        if self.error is not None:
            raise self.error
        if self.text is None:
            return None
        return CompanyProfileArtifact(
            digest=self.digest,
            text=self.text,
            labels={"io.sbx-studio.role": "company-profile"},
        )

    async def aclose(self) -> None:
        self.closed = True


class _HealthStub:
    def __init__(self) -> None:
        self.invalidated = 0

    def invalidate(self) -> None:
        self.invalidated += 1


_SAMPLE_DEFAULT: object = object()


class _Harness:
    def __init__(
        self,
        tmp_path: Path,
        *,
        text: object = _SAMPLE_DEFAULT,
        sbx: _SbxStub | None = None,
        demo: bool = False,
        with_client: bool = True,
        client_error: Exception | None = None,
        digest: str = DIGEST,
    ) -> None:
        self.tmp_path = tmp_path
        self.settings = SettingsStore(tmp_path / "data" / "settings.json")
        self.library = LibraryService(self.settings)
        self.library.create_library(tmp_path / "lib", "Test library")
        self.bound = self.library.current()
        self.bound.write_document("store", "corp", self._oci_document(), None)
        self.bound.write_document("store", "files", self._file_document(), None)
        self.engine: OperationEngine = make_engine(tmp_path)
        self.sbx = sbx if sbx is not None else _SbxStub()
        self.health = _HealthStub()
        source_text = (
            SAMPLE_PROFILE.read_text(encoding="utf-8") if text is _SAMPLE_DEFAULT else text
        )
        self.profile_client = _ProfileClient(
            cast(str | None, source_text),
            digest=digest,
            error=client_error,
        )
        self.service = CompanyProfileService(
            self.library,
            self.settings,
            client=self.sbx.as_api() if with_client else None,
            engine=self.engine,
            health=cast(HealthService, self.health),
            scrubber=SecretScrubber(),
            client_factory=lambda _store, _password, _ca: self.profile_client,
            demo=demo,
        )

    @staticmethod
    def _oci_document() -> dict[str, Any]:
        return {
            "schema": 1,
            "title": "Корпоративный Nexus",
            "kind": "oci",
            "endpoint": "registry.example.test",
            "namespace": "releases",
            "auth": {"method": "anonymous"},
        }

    @staticmethod
    def _file_document() -> dict[str, Any]:
        return {
            "schema": 1,
            "title": "Файлы",
            "kind": "file",
            "endpoint": "https://files.example.test",
            "namespace": "team",
            "auth": {"method": "anonymous"},
            "file": {"type": "nexus-raw", "repository": "templates"},
        }

    async def final(self, op: Any) -> Any:
        return await self.engine.wait_terminal(op.id, timeout=10.0)


def _calls(stub: _SbxStub, *prefix: str) -> list[list[str]]:
    return [call for call in stub.calls if call[: len(prefix)] == list(prefix)]


# --- сводка --------------------------------------------------------------------


async def test_summary_reports_profile_and_missing(tmp_path: Path) -> None:
    harness = _Harness(tmp_path, text=PROFILE_WITHOUT_ASSETS)
    summary = await harness.service.summary("corp")
    assert summary.found is True
    assert summary.title == "Минимальный профиль"
    assert summary.version == "2027.02"
    assert summary.updated_at is None
    assert summary.digest == DIGEST
    assert harness.profile_client.namespaces == ["releases"]
    assert harness.profile_client.closed is True

    empty = _Harness(tmp_path / "empty", text=None)
    missing = await empty.service.summary("corp")
    assert missing.found is False
    assert missing.title is None and missing.digest is None


async def test_summary_unknown_store_and_file_store(tmp_path: Path) -> None:
    harness = _Harness(tmp_path)
    with pytest.raises(CodeError) as caught:
        await harness.service.summary("nope")
    assert caught.value.body.code == "store.not_found"

    with pytest.raises(CodeError) as caught:
        await harness.service.summary("files")
    assert caught.value.body.code == "store.kind_unsupported"
    assert caught.value.body.params.get("kind") == "file"


async def test_preview_and_summary_in_demo_are_refused(tmp_path: Path) -> None:
    harness = _Harness(tmp_path, demo=True)
    with pytest.raises(CodeError) as caught:
        await harness.service.summary("corp")
    assert caught.value.body.code == "system.demo"
    with pytest.raises(CodeError) as caught:
        await harness.service.preview("corp")
    assert caught.value.body.code == "system.demo"
    with pytest.raises(CodeError) as caught:
        await harness.service.submit_apply("corp")
    assert caught.value.body.code == "system.demo"


# --- предпросмотр --------------------------------------------------------------


async def test_preview_lists_changes_for_profile(tmp_path: Path) -> None:
    harness = _Harness(tmp_path)

    preview = await harness.service.preview("corp")

    assert preview.found is True
    assert preview.store_id == "corp"
    assert preview.title == "Профиль компании «Пример»"
    assert preview.version == "2027.01"
    assert preview.updated_at == "2027-01-01T10:00:00Z"
    assert preview.digest == DIGEST
    assert preview.applied is False
    changes = {change.id: change for change in preview.changes}
    assert list(changes) == [
        "sbx.proxy",
        "sbx.noProxy",
        "sbx.telemetry",
        "sbx.policyMode",
        "app.proxyBypass",
        "app.defaultResources",
        "certificates",
        "providers",
    ]
    assert "stores" not in changes
    assert changes["sbx.proxy"].current == ""
    assert changes["sbx.proxy"].target == "http://proxy.corp.example:8080"
    assert changes["sbx.proxy"].changed is True
    assert changes["sbx.noProxy"].current == []
    assert changes["sbx.noProxy"].target == [
        "nexus.corp.example",
        "*.corp.example",
        ".internal.example",
        "10.0.0.0/8",
        "172.16.0.0/12",
    ]
    assert changes["sbx.telemetry"].current is True  # telemetry.disabled=false
    assert changes["sbx.telemetry"].target is False
    assert changes["sbx.policyMode"].current == "not_initialized"
    assert changes["sbx.policyMode"].target == "deny-all"
    assert changes["app.proxyBypass"].current == []
    assert changes["app.proxyBypass"].target == [
        "nexus.corp.example",
        "*.corp.example",
        ".internal.example",
        "10.0.0.0/8",
        "192.168.0.0/16",
    ]
    assert changes["app.defaultResources"].current is None
    assert changes["app.defaultResources"].target == {"cpus": 2, "memory": "4g"}
    assert changes["certificates"].current == []
    assert changes["certificates"].target == ["demo-ca"]
    assert changes["providers"].current == []
    assert changes["providers"].target == ["demo-cloud", "demo-local"]
    # Предпросмотр ничего не меняет.
    assert harness.settings.data.company_profile is None
    assert harness.settings.data.proxy_bypass == []
    assert not harness.bound.certificate_path("demo-ca").is_file()


async def test_preview_shows_no_changes_when_already_applied(tmp_path: Path) -> None:
    sbx = _SbxStub(
        [
            _entry("proxy", "http://proxy.corp.example:8080"),
            _entry("no_proxy", "nexus.corp.example,*.corp.example"),
            _entry("telemetry.disabled", True, type_="bool"),
        ],
        policy_mode="deny-all",
    )
    harness = _Harness(tmp_path, text=PROFILE_WITHOUT_ASSETS, sbx=sbx)
    first = await harness.final(await harness.service.submit_apply("corp"))
    assert first.status == OperationStatus.SUCCEEDED

    preview = await harness.service.preview("corp")

    assert preview.applied is True
    assert preview.changes
    assert all(change.changed is False for change in preview.changes)


async def test_preview_applied_requires_same_version_and_digest(tmp_path: Path) -> None:
    harness = _Harness(tmp_path, text=PROFILE_WITHOUT_ASSETS)
    harness.settings.update(
        lambda draft: setattr(
            draft,
            "company_profile",
            CompanyApplied(
                store_id="corp",
                title="Минимальный профиль",
                version="2027.02",
                digest="sha256:" + "b" * 64,
                applied_at=datetime(2027, 1, 1, tzinfo=UTC),
                sbx=AppliedSbxSettings(proxy="http://proxy.corp.example:8080"),
            ),
        )
    )

    preview = await harness.service.preview("corp")
    assert preview.applied is False


async def test_preview_invalid_profile_and_unauthorized(tmp_path: Path) -> None:
    harness = _Harness(tmp_path, text="schema: 1\ntitle: [\n")
    with pytest.raises(CodeError) as caught:
        await harness.service.preview("corp")
    assert caught.value.body.code == "company.profile_invalid"

    unauthorized = _Harness(
        tmp_path / "unauth",
        client_error=CodeError(
            ErrorBody(
                code="store.unauthorized", technical="401", hints=["store.hint.check_credentials"]
            )
        ),
    )
    with pytest.raises(CodeError) as caught:
        await unauthorized.service.preview("corp")
    assert caught.value.body.code == "store.unauthorized"


async def test_preview_missing_profile_is_not_error(tmp_path: Path) -> None:
    harness = _Harness(tmp_path, text=None)
    preview = await harness.service.preview("corp")
    assert preview.found is False
    assert preview.store_id == "corp"
    assert preview.changes == []
    assert preview.applied is False


# --- применение ----------------------------------------------------------------


async def test_apply_sets_sbx_app_settings_assets_and_record(tmp_path: Path) -> None:
    harness = _Harness(tmp_path)

    submitted = await harness.service.submit_apply("corp")
    assert submitted.type == "company.apply"
    assert submitted.title.code == "op.company.apply"
    assert submitted.title.params.get("store") == "Корпоративный Nexus"
    final = await harness.final(submitted)

    assert final.status == OperationStatus.SUCCEEDED
    assert [step.id for step in final.steps] == list(APPLY_STEPS)
    assert all(step.status == "succeeded" for step in final.steps)
    details = {step.id: step.detail for step in final.steps}
    assert details["profile"]["digest"] == DIGEST
    assert details["sbx"]["requiresRestart"] is True
    assert details["applied"]["requiresRestart"] is True

    # Настройки sbx изменены через CLI с проверкой чтением.
    assert ["settings", "set", "proxy", "http://proxy.corp.example:8080"] in harness.sbx.calls
    assert [
        "settings",
        "set",
        "no_proxy",
        "nexus.corp.example,*.corp.example,.internal.example,10.0.0.0/8,172.16.0.0/12",
    ] in harness.sbx.calls
    assert ["settings", "set", "telemetry.disabled", "true"] in harness.sbx.calls
    assert ["settings", "get", "proxy"] in harness.sbx.calls
    assert ["policy", "init", "deny-all"] in harness.sbx.calls

    # Настройки приложения записаны.
    current = harness.settings.data
    assert current.proxy_bypass == [
        "nexus.corp.example",
        "*.corp.example",
        ".internal.example",
        "10.0.0.0/8",
        "192.168.0.0/16",
    ]
    assert current.default_resources == DefaultResources(cpus=2, memory="4g")

    # Сертификат и провайдеры созданы в библиотеке.
    assert harness.bound.certificate_path("demo-ca").is_file()
    assert (
        harness.bound.certificate_path("demo-ca")
        .read_text(encoding="utf-8")
        .startswith("-----BEGIN CERTIFICATE-----")
    )
    for provider_id in ("demo-cloud", "demo-local"):
        document = harness.bound.read_document("provider", provider_id)
        assert document.model is not None
    assert harness.bound.read_document("provider", "demo-cloud").document_json()["endpoint"] == (
        "https://api.demo-cloud.test/v1"
    )

    # Запись о применении.
    applied = current.company_profile
    assert applied is not None
    assert applied.store_id == "corp"
    assert applied.title == "Профиль компании «Пример»"
    assert applied.version == "2027.01"
    assert applied.digest == DIGEST
    assert applied.sbx.proxy == "http://proxy.corp.example:8080"
    assert applied.sbx.no_proxy == [
        "nexus.corp.example",
        "*.corp.example",
        ".internal.example",
        "10.0.0.0/8",
        "172.16.0.0/12",
    ]
    assert applied.sbx.telemetry is False
    assert applied.sbx.policy_mode == "deny-all"
    assert applied.app.proxy_bypass == current.proxy_bypass
    assert applied.app.default_resources == DefaultResources(cpus=2, memory="4g")
    assert applied.certificates == ["demo-ca"]
    assert applied.providers == ["demo-cloud", "demo-local"]
    # Кэш «Доктора» сброшен.
    assert harness.health.invalidated >= 1
    # Перезапуск демона не выполняется: в журнале предупреждение.
    log = harness.engine.logs.read_text(final.id)
    assert "daemon restart is required" in log
    assert "not restarted automatically" in log
    # После применения предпросмотр считает профиль применённым.
    preview = await harness.service.preview("corp")
    assert preview.applied is True
    assert all(change.changed is False for change in preview.changes)


async def test_apply_is_idempotent_and_keeps_existing_assets(tmp_path: Path) -> None:
    harness = _Harness(tmp_path, text=PROFILE_WITHOUT_ASSETS)
    first = await harness.final(await harness.service.submit_apply("corp"))
    assert first.status == OperationStatus.SUCCEEDED
    calls_after_first = len(harness.sbx.calls)
    record_after_first = harness.settings.data.company_profile
    assert record_after_first is not None

    # Повторное применение: уведомлённые настройки уже равны, CLI не вызывается.
    second = await harness.final(await harness.service.submit_apply("corp"))
    assert second.status == OperationStatus.SUCCEEDED
    new_calls = harness.sbx.calls[calls_after_first:]
    assert not [call for call in new_calls if call[:2] == ["settings", "set"]]
    assert not [call for call in new_calls if call[:2] == ["policy", "init"]]
    detail = {step.id: step.detail for step in second.steps}
    assert detail["sbx"]["requiresRestart"] is False
    assert detail["applied"]["requiresRestart"] is False
    record_after_second = harness.settings.data.company_profile
    assert record_after_second is not None
    assert record_after_second.version == record_after_first.version
    assert record_after_second.digest == record_after_first.digest
    # Одна запись в settings.json, не список.
    raw = json.loads((tmp_path / "data" / "settings.json").read_text(encoding="utf-8"))
    assert isinstance(raw["companyProfile"], dict)
    assert raw["companyProfile"]["version"] == "2027.02"
    # Профиль без сертификатов и провайдеров их и не создаёт.
    assert not harness.bound.certificate_path("demo-ca").is_file()


async def test_apply_keeps_existing_certificate_with_different_content(tmp_path: Path) -> None:
    harness = _Harness(tmp_path)
    harness.bound.write_certificate("demo-ca", b"existing certificate bytes")

    final = await harness.final(await harness.service.submit_apply("corp"))

    assert final.status == OperationStatus.SUCCEEDED
    certificates = next(step for step in final.steps if step.id == "certificates")
    assert certificates.detail["different"] == ["demo-ca"]
    assert certificates.detail["created"] == []
    assert harness.bound.certificate_path("demo-ca").read_bytes() == b"existing certificate bytes"
    log = harness.engine.logs.read_text(final.id)
    assert "different content; kept as is" in log


async def test_apply_existing_provider_is_not_overwritten(tmp_path: Path) -> None:
    harness = _Harness(tmp_path)
    harness.bound.write_document(
        "provider",
        "demo-cloud",
        {
            "schema": 1,
            "title": "Свой провайдер",
            "endpoint": "https://own.example.test/v1",
            "models": [{"id": "own"}],
        },
        None,
    )

    final = await harness.final(await harness.service.submit_apply("corp"))

    assert final.status == OperationStatus.SUCCEEDED
    providers = next(step for step in final.steps if step.id == "providers")
    assert "demo-cloud" in providers.detail["existing"]
    assert providers.detail["created"] == ["demo-local"]
    document = harness.bound.read_document("provider", "demo-cloud").document_json()
    assert document["title"] == "Свой провайдер"
    assert document["endpoint"] == "https://own.example.test/v1"


async def test_apply_skips_unspecified_fields(tmp_path: Path) -> None:
    harness = _Harness(tmp_path, text=MINIMAL_PROFILE)

    final = await harness.final(await harness.service.submit_apply("corp"))

    assert final.status == OperationStatus.SUCCEEDED
    statuses = {step.id: step.status for step in final.steps}
    assert statuses == {
        "profile": "succeeded",
        "sbx": "skipped",
        "app": "skipped",
        "certificates": "skipped",
        "providers": "skipped",
        "applied": "succeeded",
    }
    # Настройки sbx не читались и не менялись.
    assert not _calls(harness.sbx, "settings")
    applied = harness.settings.data.company_profile
    assert applied is not None
    assert applied.sbx.proxy is None and applied.sbx.no_proxy is None
    assert applied.sbx.telemetry is None and applied.sbx.policy_mode is None
    assert applied.app.proxy_bypass is None and applied.app.default_resources is None
    assert applied.certificates == [] and applied.providers == []


async def test_apply_profile_not_found_fails_at_profile_step(tmp_path: Path) -> None:
    harness = _Harness(tmp_path, text=None)

    final = await harness.final(await harness.service.submit_apply("corp"))

    assert final.status == OperationStatus.FAILED
    assert final.error is not None and final.error.code == "company.profile_not_found"
    assert [step.id for step in final.steps] == ["profile"]
    assert final.steps[0].status == "failed"
    assert harness.settings.data.company_profile is None


async def test_apply_failure_midway_keeps_applied_and_no_record(tmp_path: Path) -> None:
    sbx = _SbxStub(set_error_key="no_proxy")
    harness = _Harness(tmp_path, text=PROFILE_WITHOUT_ASSETS, sbx=sbx)

    final = await harness.final(await harness.service.submit_apply("corp"))

    assert final.status == OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "sbx_setting.apply_failed"
    assert final.error.params.get("key") == "no_proxy"
    assert final.error.output == "error: rejected by policy"
    statuses = {step.id: step.status for step in final.steps}
    assert statuses == {"profile": "succeeded", "sbx": "failed"}
    # proxy уже изменён и остаётся, no_proxy — нет.
    entries = {entry.key: entry for entry in sbx.entries}
    assert entries["proxy"].value == "http://proxy.corp.example:8080"
    assert entries["no_proxy"].value == ""
    # Настройки приложения не тронуты, запись о применении не стоит.
    assert harness.settings.data.proxy_bypass == []
    assert harness.settings.data.default_resources is None
    assert harness.settings.data.company_profile is None


async def test_apply_failure_keeps_previous_applied_record(tmp_path: Path) -> None:
    sbx = _SbxStub(set_error_key="no_proxy")
    harness = _Harness(tmp_path, text=PROFILE_WITHOUT_ASSETS, sbx=sbx)
    previous = CompanyApplied(
        store_id="corp",
        title="Старый профиль",
        version="2026.12",
        digest="sha256:" + "c" * 64,
        applied_at=datetime(2026, 12, 31, tzinfo=UTC),
        sbx=AppliedSbxSettings(proxy="http://old.proxy.example:8080"),
    )
    harness.settings.update(lambda draft: setattr(draft, "company_profile", previous))

    final = await harness.final(await harness.service.submit_apply("corp"))

    assert final.status == OperationStatus.FAILED
    current = harness.settings.data.company_profile
    assert current is not None
    assert current.version == "2026.12"
    assert current.digest == "sha256:" + "c" * 64


async def test_apply_policy_mode_conflict_does_not_reset(tmp_path: Path) -> None:
    sbx = _SbxStub(policy_mode="balanced")
    profile = """\
schema: 1
title: Политика
version: "1.0"
sbx:
  policyMode: deny-all
"""
    harness = _Harness(tmp_path, text=profile, sbx=sbx)

    final = await harness.final(await harness.service.submit_apply("corp"))

    assert final.status == OperationStatus.FAILED
    assert final.error is not None
    assert final.error.code == "company.policy_mode_conflict"
    assert final.error.params == {"current": "balanced", "target": "deny-all"}
    # Сброса и перезапуска демона нет.
    assert not _calls(sbx, "policy", "init")
    assert harness.settings.data.company_profile is None


async def test_apply_policy_mode_already_equal_skips_init(tmp_path: Path) -> None:
    sbx = _SbxStub(policy_mode="deny-all")
    profile = """\
schema: 1
title: Политика
version: "1.0"
sbx:
  policyMode: deny-all
"""
    harness = _Harness(tmp_path, text=profile, sbx=sbx)

    final = await harness.final(await harness.service.submit_apply("corp"))

    assert final.status == OperationStatus.SUCCEEDED
    assert not _calls(sbx, "policy", "init")
    assert harness.settings.data.company_profile is not None


async def test_apply_locked_and_unknown_sbx_settings(tmp_path: Path) -> None:
    locked_entry = _entry("no_proxy", "", source="env")
    sbx = _SbxStub(
        [_entry("proxy", ""), locked_entry, _entry("telemetry.disabled", False, type_="bool")]
    )
    harness = _Harness(tmp_path, text=PROFILE_WITHOUT_ASSETS, sbx=sbx)

    final = await harness.final(await harness.service.submit_apply("corp"))
    assert final.status == OperationStatus.FAILED
    assert final.error is not None and final.error.code == "sbx_setting.locked"
    assert final.error.params.get("key") == "no_proxy"
    assert final.error.params.get("source") == "env"

    unknown = _SbxStub([_entry("no_proxy", ""), _entry("telemetry.disabled", False, type_="bool")])
    harness2 = _Harness(tmp_path / "unknown", text=PROFILE_WITHOUT_ASSETS, sbx=unknown)
    final2 = await harness2.final(await harness2.service.submit_apply("corp"))
    assert final2.status == OperationStatus.FAILED
    assert final2.error is not None and final2.error.code == "sbx_setting.unknown_key"
    assert final2.error.params.get("key") == "proxy"


async def test_apply_verify_mismatch_fails_sbx_step(tmp_path: Path) -> None:
    sbx = _SbxStub(ignore_set=True)
    harness = _Harness(tmp_path, text=PROFILE_WITHOUT_ASSETS, sbx=sbx)

    final = await harness.final(await harness.service.submit_apply("corp"))

    assert final.status == OperationStatus.FAILED
    assert final.error is not None and final.error.code == "sbx_setting.verify_mismatch"
    assert final.error.params.get("key") == "proxy"
    assert _calls(sbx, "settings", "get", "proxy")


async def test_apply_daemon_not_running_fails_without_cli(tmp_path: Path) -> None:
    sbx = _SbxStub(running=False)
    harness = _Harness(tmp_path, text=PROFILE_WITHOUT_ASSETS, sbx=sbx)

    final = await harness.final(await harness.service.submit_apply("corp"))

    assert final.status == OperationStatus.FAILED
    assert final.error is not None and final.error.code == "daemon.not_running"
    assert sbx.calls == []
    # Предыдущие шаги до sbx выполнены, но запись не стоит.
    assert harness.settings.data.company_profile is None


async def test_apply_without_sbx_client(tmp_path: Path) -> None:
    harness = _Harness(tmp_path, text=PROFILE_WITHOUT_ASSETS, with_client=False)
    with pytest.raises(CodeError) as caught:
        await harness.service.submit_apply("corp")
    assert caught.value.body.code == "system.no_sbx"
