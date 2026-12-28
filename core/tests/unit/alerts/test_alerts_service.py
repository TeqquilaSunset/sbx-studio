"""Оповещения обзора: источники и сборка отчёта (FR-DASH-04, T-3.6.13)."""

from __future__ import annotations

import datetime
import logging
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from sbx_studio.alerts.service import Alert, AlertsService, AlertsView
from sbx_studio.library.service import LibraryService
from sbx_studio.profiles.models import Profile
from sbx_studio.providers.models import ProviderView
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.models import SandboxSummary, TemplateImage
from sbx_studio.sbx.parsers import SbxError
from sbx_studio.shared.problems import CodeError, ErrorBody
from sbx_studio.store.settings import SettingsStore

NOW = datetime.datetime(2026, 12, 18, 12, 0, 0, tzinfo=datetime.UTC)
LOGGER = "sbx_studio.alerts.service"


def _cert_pem(days_valid: int) -> str:
    """Самоподписанный сертификат: срок истекает через ``days_valid`` от NOW."""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "alerts-test")])
    certificate = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(NOW - datetime.timedelta(days=2 - min(0, days_valid)))
        .not_valid_after(NOW + datetime.timedelta(days=days_valid))
        .sign(key, hashes.SHA256())
    )
    return certificate.public_bytes(serialization.Encoding.PEM).decode("ascii")


def _write_cert(directory: Path, name: str, days_valid: int) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    (directory / name).write_text(_cert_pem(days_valid), encoding="utf-8", newline="\n")


class StubAlertsClient:
    """Клиент ``sbx`` для оповещений: шаблоны и песочницы в памяти."""

    def __init__(self) -> None:
        self.templates: list[TemplateImage] = []
        self.sandboxes: list[SandboxSummary] = []
        self.templates_error: Exception | None = None
        self.sandboxes_error: Exception | None = None

    def list_all_templates(self, *, on_output: Any = None) -> list[TemplateImage]:
        del on_output
        if self.templates_error is not None:
            raise self.templates_error
        return [item.model_copy(deep=True) for item in self.templates]

    def list_sandboxes(self, *, on_output: Any = None) -> list[SandboxSummary]:
        del on_output
        if self.sandboxes_error is not None:
            raise self.sandboxes_error
        return [item.model_copy(deep=True) for item in self.sandboxes]


class Harness:
    """Служба оповещений с подменяемыми источниками и настоящей библиотекой."""

    def __init__(self, tmp_path: Path, *, with_client: bool = True) -> None:
        self.settings = SettingsStore(tmp_path / "settings.json")
        self.library = LibraryService(self.settings)
        self.library.create_library(tmp_path / "lib", "Тест")
        self.root = self.library.current().root
        self.client: StubAlertsClient | None = StubAlertsClient() if with_client else None
        self.profiles_list: list[Profile] = []
        self.outdated: set[str] = set()
        self.changed: dict[str, list[str]] = {}
        self.divergence_calls: list[str] = []
        self.provider_list: list[ProviderView] = []
        self.provider_error: Exception | None = None
        self.certs_dir: Path | None = self.root / "certs"
        self.certs_error: Exception | None = None
        self.is_building = False
        self.clock_value = NOW

    def add_image(
        self,
        name: str = "demo",
        version: str = "1.0.0",
        *,
        bound: Any = None,
    ) -> None:
        library = bound if bound is not None else self.library.current()
        library.write_document(
            "image",
            name,
            {
                "schema": 1,
                "title": f"Образ {name}",
                "version": version,
                "agent": {"kind": "shell"},
                "network": {"groups": ["opencode"]},
            },
            None,
        )

    def add_tar(self, name: str, version: str = "1.0.0", *, root: Path | None = None) -> Path:
        folder = (root or self.root) / ".studio" / "dist"
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"{name}-{version}.tar"
        path.write_bytes(b"tar")
        return path

    def _provider_views(self) -> list[ProviderView]:
        if self.provider_error is not None:
            raise self.provider_error
        return list(self.provider_list)

    def _certificates_dir(self) -> Path | None:
        if self.certs_error is not None:
            raise self.certs_error
        return self.certs_dir

    def _divergence(self, image_id: str) -> tuple[bool, list[str]]:
        self.divergence_calls.append(image_id)
        return image_id in self.outdated, list(self.changed.get(image_id, []))

    def service(
        self,
        *,
        provider_views: Callable[[], list[ProviderView]] | None = None,
    ) -> AlertsService:
        client = cast(SbxApi, self.client) if self.client is not None else None
        return AlertsService(
            library=self.library,
            client=client,
            profiles=lambda: list(self.profiles_list),
            divergence=self._divergence,
            provider_views=provider_views or self._provider_views,
            certificates_dir=self._certificates_dir,
            building=lambda: self.is_building,
            clock=lambda: self.clock_value,
        )

    def alerts(
        self,
        *,
        provider_views: Callable[[], list[ProviderView]] | None = None,
    ) -> AlertsView:
        return self.service(provider_views=provider_views).alerts()


def _row(alert: Alert) -> dict[str, Any]:
    return alert.model_dump(mode="json", by_alias=True)


@pytest.fixture()
def harness(tmp_path: Path) -> Harness:
    return Harness(tmp_path)


def _sbx_error() -> SbxError:
    return SbxError("sbx.command_failed", {"args": []}, "sbx failed")


# --- пустой отчёт и порядок --------------------------------------------------


def test_empty_report_has_no_items_and_no_unchecked(harness: Harness) -> None:
    view = harness.alerts()

    assert view.items == []
    assert view.unchecked == []
    assert view.checked_at == NOW
    body = view.model_dump(mode="json", by_alias=True)
    assert body == {
        "items": [],
        "unchecked": [],
        "checkedAt": "2026-12-18T12:00:00.000Z",
    }


def test_all_sources_order_matches_fr_dash_04(harness: Harness) -> None:
    harness.add_image("demo", "1.0.0")
    harness.profiles_list = [Profile(id="p1", title="Профиль", image="demo")]
    harness.outdated = {"demo"}
    harness.provider_list = [
        ProviderView(
            name="cloud",
            title="Облако",
            endpoint="https://api.example/v1",
            local=False,
            secret_env="CLOUD_KEY",
            key_present=False,
        )
    ]
    _write_cert(cast(Path, harness.certs_dir), "soon.pem", 12)
    harness.client = cast(StubAlertsClient, harness.client)
    harness.client.sandboxes = [SandboxSummary(name="sbx-kit-left")]

    view = harness.alerts()

    assert view.unchecked == []
    assert [alert.kind for alert in view.items] == [
        "profile_without_artifact",
        "image_outdated",
        "provider_key_missing",
        "certificate_expiring",
        "build_sandbox_left",
    ]


# --- профили без шаблона и тара ----------------------------------------------


def test_profile_without_artifact_alert_fields_and_skips(harness: Harness) -> None:
    harness.add_image("demo", "1.0.0")
    harness.profiles_list = [
        Profile(id="p1", title="Профиль", image="demo"),
        Profile(id="p2", title="Без образа", image="ghost"),
        Profile(id="p3", title="Пустой образ", image=""),
    ]

    view = harness.alerts()

    assert view.unchecked == []
    assert [_row(alert) for alert in view.items] == [
        {
            "kind": "profile_without_artifact",
            "severity": "warn",
            "message": {
                "code": "alert.profile_without_artifact",
                "params": {"profile": "p1", "image": "demo", "version": "1.0.0"},
            },
            "action": {"code": "alert.action.build_image", "params": {"image": "demo"}},
        }
    ]


def test_profile_with_template_or_tar_is_not_alerted(harness: Harness) -> None:
    harness.add_image("with-template", "1.0.0")
    harness.add_image("with-tar", "1.0.0")
    harness.add_image("versioned", "1.0.0")
    harness.add_tar("with-tar", "1.0.0")
    harness.add_tar("versioned", "2.0.0")
    cast(StubAlertsClient, harness.client).templates = [
        TemplateImage(
            id="sha256:tpl",
            repository="docker.io/library/with-template",
            tag="1.0.0",
            digest="sha256:tpl",
        ),
        TemplateImage(
            id="sha256:old",
            repository="docker.io/library/versioned",
            tag="1.0.0",
            digest="sha256:old",
        ),
    ]
    harness.profiles_list = [
        Profile(id="p1", title="Шаблон", image="with-template"),
        Profile(id="p2", title="Тар", image="with-tar"),
        Profile(
            id="p3",
            title="Версия профиля",
            image="versioned",
            image_version="2.0.0",
        ),
    ]

    view = harness.alerts()

    assert view.items == []
    assert view.unchecked == []


def test_profile_version_mismatch_alerts_with_profile_version(harness: Harness) -> None:
    harness.add_image("versioned", "1.0.0")
    harness.add_tar("versioned", "1.0.0")
    harness.profiles_list = [
        Profile(
            id="p1",
            title="Другая версия",
            image="versioned",
            image_version="2.0.0",
        )
    ]

    view = harness.alerts()

    assert view.unchecked == []
    assert len(view.items) == 1
    alert = view.items[0]
    assert alert.kind == "profile_without_artifact"
    assert alert.message.params == {
        "profile": "p1",
        "image": "versioned",
        "version": "2.0.0",
    }
    assert alert.action.params == {"image": "versioned"}


def test_profile_library_rules_and_current_fallback(harness: Harness, tmp_path: Path) -> None:
    first_id = harness.library.current().id
    second = harness.library.create_library(tmp_path / "lib2", "Вторая")
    second_bound = harness.library.get(second.id)
    harness.add_image("demo", "1.0.0")
    harness.add_image("demo", "1.0.0", bound=second_bound)
    # Тар есть только во второй библиотеке; текущая — тоже вторая после создания.
    harness.add_tar("demo", "1.0.0", root=second_bound.root)
    harness.library.set_current(first_id)

    harness.profiles_list = [
        Profile(id="in-first", title="Первая", image="demo", library=first_id),
        Profile(id="in-second", title="Вторая", image="demo", library=second.id),
        Profile(id="removed", title="Снятая", image="demo", library="lib-missing"),
    ]

    view = harness.alerts()

    assert [alert.message.params["profile"] for alert in view.items] == [
        "in-first",
        "removed",
    ]

    # Снятая библиотека ведёт к текущей: во второй тар есть — оповещения нет.
    harness.library.set_current(second.id)
    view = harness.alerts()

    assert [alert.message.params["profile"] for alert in view.items] == ["in-first"]


def test_profile_source_unavailable_without_client_or_on_cli_error(
    harness: Harness,
) -> None:
    harness.add_image("demo", "1.0.0")
    harness.profiles_list = [Profile(id="p1", title="Профиль", image="demo")]

    harness.client = None
    view = harness.alerts()
    assert view.items == []
    assert view.unchecked == []

    harness.client = StubAlertsClient()
    harness.client.templates_error = _sbx_error()
    view = harness.alerts()
    assert view.items == []
    assert view.unchecked == ["profile_without_artifact"]

    harness.client.templates_error = OSError("sbx is gone")
    view = harness.alerts()
    assert view.unchecked == ["profile_without_artifact"]


def test_missing_current_library_is_empty_not_unchecked(tmp_path: Path) -> None:
    library = LibraryService(SettingsStore(tmp_path / "empty-settings.json"))
    service = AlertsService(
        library=library,
        client=None,
        profiles=lambda: [Profile(id="p1", title="Профиль", image="demo")],
        divergence=lambda image_id: (True, ["image"]),
        provider_views=lambda: [],
        certificates_dir=lambda: tmp_path,
        building=lambda: False,
        clock=lambda: NOW,
    )

    view = service.alerts()

    assert view.items == []
    assert view.unchecked == []
    assert view.checked_at == NOW


# --- образы после сборки -----------------------------------------------------


def test_image_outdated_alerts_in_document_order(harness: Harness) -> None:
    # Стартовая библиотека содержит образ opencode; добавим demo.
    harness.add_image("demo", "1.0.0")
    harness.outdated = {"demo", "opencode"}
    harness.changed = {"demo": ["image"], "opencode": ["group.opencode"]}

    view = harness.alerts()

    assert view.unchecked == []
    assert harness.divergence_calls == ["demo", "opencode"]
    assert [_row(alert) for alert in view.items] == [
        {
            "kind": "image_outdated",
            "severity": "warn",
            "message": {"code": "alert.image_outdated", "params": {"image": "demo"}},
            "action": {"code": "alert.action.build_image", "params": {"image": "demo"}},
        },
        {
            "kind": "image_outdated",
            "severity": "warn",
            "message": {"code": "alert.image_outdated", "params": {"image": "opencode"}},
            "action": {"code": "alert.action.build_image", "params": {"image": "opencode"}},
        },
    ]


def test_image_outdated_empty_when_nothing_diverged(harness: Harness) -> None:
    harness.outdated = set()

    view = harness.alerts()

    assert view.items == []
    assert view.unchecked == []
    assert harness.divergence_calls == ["opencode"]


# --- провайдеры без ключа ----------------------------------------------------


def test_provider_key_missing_alerts_and_local_skipped(harness: Harness) -> None:
    harness.provider_list = [
        ProviderView(
            name="cloud",
            title="Облако",
            endpoint="https://api.example/v1",
            local=False,
            secret_env="CLOUD_KEY",
            key_present=False,
        ),
        ProviderView(
            name="local",
            title="Локальный",
            endpoint="http://localhost:11434/v1",
            local=True,
            secret_env=None,
            key_present=False,
        ),
        ProviderView(
            name="with-key",
            title="С ключом",
            endpoint="https://api2.example/v1",
            local=False,
            secret_env="WITH_KEY",
            key_present=True,
        ),
    ]

    view = harness.alerts()

    assert view.unchecked == []
    assert [_row(alert) for alert in view.items] == [
        {
            "kind": "provider_key_missing",
            "severity": "warn",
            "message": {
                "code": "alert.provider_key_missing",
                "params": {"provider": "cloud", "env": "CLOUD_KEY"},
            },
            "action": {"code": "alert.action.add_key", "params": {"env": "CLOUD_KEY"}},
        }
    ]


def test_provider_unknown_only_unchecked_when_all_unknown(harness: Harness) -> None:
    unknown = ProviderView(
        name="cloud",
        title="Облако",
        endpoint="https://api.example/v1",
        secret_env="CLOUD_KEY",
        key_present=None,
    )
    missing = ProviderView(
        name="other",
        title="Другой",
        endpoint="https://api2.example/v1",
        secret_env="OTHER_KEY",
        key_present=False,
    )
    local = ProviderView(
        name="local",
        title="Локальный",
        endpoint="http://localhost:11434/v1",
        local=True,
        secret_env=None,
        key_present=None,
    )

    harness.provider_list = [unknown, local]
    view = harness.alerts()
    assert view.items == []
    assert view.unchecked == ["provider_key_missing"]

    harness.provider_list = [unknown, missing]
    view = harness.alerts()
    assert view.unchecked == []
    assert [alert.message.params["provider"] for alert in view.items] == ["other"]

    harness.provider_list = [local]
    view = harness.alerts()
    assert view.items == []
    assert view.unchecked == []


def test_provider_source_handles_missing_library_code_error(harness: Harness) -> None:
    error = CodeError(ErrorBody(code="library.no_current"))
    view = harness.alerts(provider_views=lambda: (_ for _ in ()).throw(error))
    assert view.items == []
    assert view.unchecked == []


# --- сертификаты -------------------------------------------------------------


def test_certificate_alerts_only_expiring_and_expired(harness: Harness) -> None:
    directory = cast(Path, harness.certs_dir)
    _write_cert(directory, "a-expired.pem", -5)
    _write_cert(directory, "b-soon.pem", 12)
    _write_cert(directory, "c-ok.pem", 200)
    (directory / "d-key.pem").write_text(
        "-----BEGIN RSA PRIVATE KEY-----\nmarker\n-----END RSA PRIVATE KEY-----\n",
        encoding="utf-8",
    )
    (directory / "e-junk.pem").write_text("\x30\x82 binary junk", encoding="utf-8")
    (directory / "f-broken.pem").write_text(
        "-----BEGIN CERTIFICATE-----\nnot base64\n-----END CERTIFICATE-----\n",
        encoding="utf-8",
    )
    harness.clock_value = NOW

    view = harness.alerts()

    assert view.unchecked == []
    assert [_row(alert) for alert in view.items] == [
        {
            "kind": "certificate_expired",
            "severity": "fail",
            "message": {
                "code": "alert.certificate_expired",
                "params": {"file": "a-expired.pem"},
            },
            "action": {
                "code": "alert.action.open_certificates",
                "params": {},
            },
        },
        {
            "kind": "certificate_expiring",
            "severity": "warn",
            "message": {
                "code": "alert.certificate_expiring",
                "params": {"file": "b-soon.pem", "count": 12},
            },
            "action": {
                "code": "alert.action.open_certificates",
                "params": {},
            },
        },
    ]


def test_certificate_alerts_empty_without_directory_or_resolver(harness: Harness) -> None:
    # Каталога certs/ (как и сертификатов) нет — пусто, не unchecked.
    view = harness.alerts()
    assert view.items == []
    assert view.unchecked == []

    harness.certs_dir = None
    view = harness.alerts()
    assert view.items == []
    assert view.unchecked == []


def test_certificate_source_failure_marks_both_kinds_once(harness: Harness) -> None:
    harness.certs_error = RuntimeError("certs dir resolver failed")

    view = harness.alerts()

    assert view.items == []
    assert view.unchecked == ["certificate_expiring", "certificate_expired"]


# --- сборочные песочницы -----------------------------------------------------


def test_build_sandbox_leftover_alert_and_builder_excluded(harness: Harness) -> None:
    client = cast(StubAlertsClient, harness.client)
    client.sandboxes = [
        SandboxSummary(name="dotnet10"),
        SandboxSummary(name="sbx-kit-builder"),
        SandboxSummary(name="sbx-kit-b"),
        SandboxSummary(name="sbx-kit-a"),
    ]

    view = harness.alerts()

    assert view.unchecked == []
    assert [_row(alert) for alert in view.items] == [
        {
            "kind": "build_sandbox_left",
            "severity": "warn",
            "message": {
                "code": "alert.build_sandbox_left",
                "params": {"names": "sbx-kit-a, sbx-kit-b", "count": 2},
            },
            "action": {"code": "alert.action.open_sandboxes", "params": {}},
        }
    ]


def test_build_sandbox_leftover_alert_includes_app_sandboxes(harness: Harness) -> None:
    client = cast(StubAlertsClient, harness.client)
    client.sandboxes = [
        SandboxSummary(name="sbx-kit-builder"),
        SandboxSummary(name="sbxstudio-check-img-def456"),
        SandboxSummary(name="sbxstudio-build-img-abc123"),
        SandboxSummary(name="dotnet10"),
    ]

    view = harness.alerts()

    assert view.unchecked == []
    assert [_row(alert) for alert in view.items] == [
        {
            "kind": "build_sandbox_left",
            "severity": "warn",
            "message": {
                "code": "alert.build_sandbox_left",
                "params": {
                    "names": "sbxstudio-build-img-abc123, sbxstudio-check-img-def456",
                    "count": 2,
                },
            },
            "action": {"code": "alert.action.open_sandboxes", "params": {}},
        }
    ]


def test_build_sandbox_source_empty_while_building_or_no_leftovers(
    harness: Harness,
) -> None:
    client = cast(StubAlertsClient, harness.client)
    client.sandboxes = [SandboxSummary(name="sbx-kit-builder"), SandboxSummary(name="dotnet10")]

    view = harness.alerts()
    assert view.items == []
    assert view.unchecked == []

    client.sandboxes = [SandboxSummary(name="sbx-kit-left")]
    harness.is_building = True
    view = harness.alerts()
    assert view.items == []
    assert view.unchecked == []

    harness.client = None
    harness.is_building = False
    view = harness.alerts()
    assert view.items == []
    assert view.unchecked == []


@pytest.mark.parametrize(
    "error",
    [_sbx_error(), OSError("sbx is gone")],
)
def test_build_sandbox_source_unavailable_marks_unchecked(
    harness: Harness, error: Exception
) -> None:
    client = cast(StubAlertsClient, harness.client)
    client.sandboxes_error = error

    view = harness.alerts()

    assert view.items == []
    assert view.unchecked == ["build_sandbox_left"]


# --- сбой источника ----------------------------------------------------------


def test_source_failure_keeps_other_sources_and_marks_unchecked(
    harness: Harness, caplog: pytest.LogCaptureFixture
) -> None:
    harness.add_image("demo", "1.0.0")
    harness.profiles_list = [Profile(id="p1", title="Профиль", image="demo")]
    harness.outdated = {"opencode"}
    _write_cert(cast(Path, harness.certs_dir), "soon.pem", 12)
    cast(StubAlertsClient, harness.client).sandboxes = [SandboxSummary(name="sbx-kit-left")]

    with caplog.at_level(logging.WARNING, logger=LOGGER):
        view = harness.alerts(
            provider_views=lambda: (_ for _ in ()).throw(RuntimeError("providers broke"))
        )

    assert view.unchecked == ["provider_key_missing"]
    assert [alert.kind for alert in view.items] == [
        "profile_without_artifact",
        "image_outdated",
        "certificate_expiring",
        "build_sandbox_left",
    ]
    assert any(
        "alerts source provider_key_missing failed: RuntimeError" in record.getMessage()
        for record in caplog.records
    )
