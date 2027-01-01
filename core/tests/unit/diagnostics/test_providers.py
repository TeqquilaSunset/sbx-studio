"""Провайдеры проверок «Доктора» на записях FakeSbx и подменных источниках (NFR-SEC-13)."""

from __future__ import annotations

import datetime
import inspect
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import cast

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

from sbx_studio.diagnostics.health import (
    CheckProvider,
    HealthCheck,
    HealthDeps,
    ProfilePorts,
    RegistryOutcome,
    SandboxCertificatesState,
    StoreHealth,
    _Compute,
    build_providers,
    check_approvals,
    check_auth,
    check_build_sandboxes,
    check_builder,
    check_certificates,
    check_daemon,
    check_disk,
    check_images,
    check_library,
    check_policy,
    check_profile_ports,
    check_proxy,
    check_registry,
    check_sandbox_certificates,
    check_sbx_path,
    check_sbx_version,
    check_server_password,
    check_ssh,
    check_stores,
    check_telemetry,
    check_virtualization,
)
from sbx_studio.diagnostics.ports import (
    BuilderStatus,
    BuilderStatusProvider,
    ServerPasswordProvider,
)
from sbx_studio.library.service import LibraryService
from sbx_studio.sbx.capabilities import Capabilities
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.commands.diagnostics import SettingEntry
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import (
    ClientVersion,
    DiagnoseCheck,
    DiagnoseReport,
    DiagnoseSummary,
    SandboxSummary,
    ServerVersion,
    VersionInfo,
)
from sbx_studio.shared.text import Localized
from sbx_studio.store.settings import SettingsStore

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"

NOW = datetime.datetime(2026, 12, 15, 12, 0, 0, tzinfo=datetime.UTC)


def _fake() -> FakeSbx:
    return FakeSbx(RecordStore(FIXTURES))


class _Box:
    """Пара «источники — библиотека»: deps для вычисления и служба библиотеки."""

    def __init__(self, deps: HealthDeps, library: LibraryService) -> None:
        self.deps = deps
        self.library = library


def _box(
    tmp_path: Path,
    *,
    client: SbxApi | None = None,
    builder: BuilderStatusProvider | None = None,
    approvals: Callable[[], list[object]] | None = None,
    certificates_dir: Callable[[], Path | None] | None = None,
    registry_probe: Callable[[], Awaitable[RegistryOutcome]] | None = None,
    disk_usage: Callable[[Path], tuple[int, int, int]] | None = None,
    which: Callable[[str], str | None] | None = None,
    client_path: str | None = None,
    clock: Callable[[], datetime.datetime] = lambda: NOW,
    with_library: bool = True,
    sandboxes_busy: Callable[[], bool] | None = None,
    stores: Callable[[], list[StoreHealth]] | None = None,
    profile_ports: Callable[[], list[ProfilePorts]] | None = None,
    server_passwords: ServerPasswordProvider | None = None,
    sandbox_certificates: Callable[[], list[SandboxCertificatesState]] | None = None,
    port_checker: Callable[[int], bool] | None = None,
    demo: bool = False,
) -> _Box:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    if with_library and not (tmp_path / "lib" / "library.yaml").exists():
        library.create_library(tmp_path / "lib")
    deps = HealthDeps(
        library=library,
        data_dir=tmp_path,
        client=client,
        client_path=client_path,
        capabilities=Capabilities(client=client) if client is not None else None,
        builder=builder,
        approvals=approvals,
        certificates_dir=certificates_dir,
        registry_probe=registry_probe,
        disk_usage=disk_usage or (lambda _path: (10, 1, 8)),
        which=which or (lambda _name: None),
        clock=clock,
        demo=demo,
        sandboxes_busy=sandboxes_busy,
        stores=stores,
        profile_ports=profile_ports,
        server_passwords=server_passwords,
        sandbox_certificates=sandbox_certificates,
        port_checker=port_checker,
    )
    return _Box(deps=deps, library=library)


def _run(provider: CheckProvider, box: _Box, *, network: bool = False) -> HealthCheck:
    ctx = _Compute(box.deps, network=network)
    result = provider(ctx)
    if inspect.isawaitable(result):
        raise AssertionError("sync helper used with async provider")
    return result


async def _run_async(provider: CheckProvider, box: _Box, *, network: bool = False) -> HealthCheck:
    ctx = _Compute(box.deps, network=network)
    result = provider(ctx)
    assert inspect.isawaitable(result)
    return await result


def _status(check: HealthCheck) -> str:
    return check.status


def _code(localized: Localized | None) -> str:
    assert localized is not None
    return localized.code


def _action_code(check: HealthCheck) -> str | None:
    return check.action.code if check.action is not None else None


# --- подменные источники -------------------------------------------------------


class _VersionStub:
    """Клиент с одним ответом ``version``; остальное проверкам не нужно."""

    def __init__(self, version: VersionInfo) -> None:
        self._version = version

    def version(self, *, on_output: object = None) -> VersionInfo:
        return self._version

    def daemon_status(self, *, on_output: object = None) -> object:
        raise NotImplementedError

    def diagnose(self, *, on_output: object = None) -> object:
        raise NotImplementedError


class _ReportStub:
    """Клиент с одним отчётом ``diagnose``."""

    def __init__(self, report: DiagnoseReport) -> None:
        self._report = report

    def diagnose(self, *, on_output: object = None) -> DiagnoseReport:
        return self._report


class _SettingsStub:
    """Клиент с одним списком настроек."""

    def __init__(self, entries: list[SettingEntry]) -> None:
        self._entries = entries

    def settings_list(self, *, on_output: object = None) -> list[SettingEntry]:
        return self._entries


class _SandboxesStub:
    """Клиент с одним списком песочниц."""

    def __init__(self, sandboxes: list[SandboxSummary]) -> None:
        self._sandboxes = sandboxes

    def list_sandboxes(self, *, on_output: object = None) -> list[SandboxSummary]:
        return self._sandboxes


class _FailingSandboxes:
    """Клиент, у которого список песочниц падает (демон недоступен)."""

    def list_sandboxes(self, *, on_output: object = None) -> list[SandboxSummary]:
        del on_output
        raise OSError("daemon is down")


class _PasswordStub:
    """Подмена источника пароля сервера: по песочнице — есть ли значение."""

    def __init__(
        self,
        stored: dict[str, bool | None] | None = None,
        profiles: dict[str, str] | None = None,
    ) -> None:
        self._stored = stored or {}
        self._profiles = profiles or {}

    def stored(self, sandbox: str) -> bool | None:
        return self._stored.get(sandbox, False)

    def profile_for(self, sandbox: str) -> str | None:
        return self._profiles.get(sandbox)


class _Done:
    """Асинхронная подмена пробы реестра: возвращает заданный итог."""

    def __init__(self, outcome: RegistryOutcome) -> None:
        self._outcome = outcome

    async def __call__(self) -> RegistryOutcome:
        return self._outcome


async def _raising_probe() -> RegistryOutcome:
    raise OSError("network is down")


class _BuilderStub:
    """Подмена порта сборщика: один статус на вызов."""

    def __init__(self, status: BuilderStatus | None) -> None:
        self._status = status

    def builder_status(self) -> BuilderStatus | None:
        return self._status


def _cert_pem(days_valid: int) -> str:
    """Самоподписанный сертификат со сроком от NOW (копия хелпера сертификатов)."""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "doctor-test")])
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


# --- sbx-path и sbx-version -----------------------------------------------------


def test_sbx_path_found(tmp_path: Path) -> None:
    box = _box(tmp_path, client=None, which=lambda _name: "C:/tools/sbx.exe")
    result = _run(check_sbx_path, box)
    assert _status(result) == "ok"
    assert result.detail.params == {"path": "C:/tools/sbx.exe"}


def test_sbx_path_bare_client_name_resolves_through_which(tmp_path: Path) -> None:
    result = _run(
        check_sbx_path,
        _box(
            tmp_path,
            client=None,
            client_path="sbx",
            which=lambda name: "C:/DockerSandboxes/bin/sbx.exe" if name == "sbx" else None,
        ),
    )
    assert _status(result) == "ok"
    assert result.detail.params == {"path": "C:/DockerSandboxes/bin/sbx.exe"}


def test_sbx_path_missing_fails_with_onboarding(tmp_path: Path) -> None:
    result = _run(check_sbx_path, _box(tmp_path, client=None))
    assert _status(result) == "fail"
    assert _action_code(result) == "health.action.open_onboarding"


def test_sbx_version_ok_on_recorded_fixture(tmp_path: Path) -> None:
    result = _run(check_sbx_version, _box(tmp_path, client=_fake()))
    assert _status(result) == "ok"
    assert result.detail.params == {"version": "v0.56.0"}


def test_sbx_version_warns_newer_without_install_action(tmp_path: Path) -> None:
    stub = _VersionStub(
        VersionInfo(
            client=ClientVersion(version="v0.99.0"),
            server=ServerVersion(version="v0.99.0", state="running"),
        )
    )
    result = _run(check_sbx_version, _box(tmp_path, client=cast(SbxApi, stub)))

    assert _status(result) == "warn"
    assert _code(result.problem) == "health.problem.sbx_version_newer"
    assert result.problem is not None
    assert result.problem.params["range"] == "0.55.2-0.57.0"
    assert result.problem.params["kind"] == "newer"
    assert result.action is None


def test_sbx_version_older_offers_update_action(tmp_path: Path) -> None:
    stub = _VersionStub(
        VersionInfo(
            client=ClientVersion(version="v0.55.1"),
            server=ServerVersion(version="v0.55.1", state="running"),
        )
    )
    result = _run(check_sbx_version, _box(tmp_path, client=cast(SbxApi, stub)))

    assert _status(result) == "warn"
    assert _code(result.problem) == "health.problem.sbx_version"
    assert _action_code(result) == "health.action.update_sbx"


def test_sbx_version_unknown_without_client(tmp_path: Path) -> None:
    result = _run(check_sbx_version, _box(tmp_path, client=None))
    assert _status(result) == "unknown"
    assert _code(result.detail) == "health.check.no_sbx"


# --- проверки на записанном отчёте diagnose --------------------------------------


def test_diagnose_based_checks_pass_on_fixture(tmp_path: Path) -> None:
    box = _box(tmp_path, client=_fake())
    for provider, diagnose_id in (
        (check_daemon, "daemon"),
        (check_auth, "authentication"),
        (check_virtualization, "virtualization"),
        (check_policy, "global-network-policy"),
        (check_ssh, "ssh-client-config"),
    ):
        result = _run(provider, box)
        assert _status(result) == "ok", provider
        assert result.diagnose_id == diagnose_id, provider


def test_ssh_warns_instead_of_fail(tmp_path: Path) -> None:
    report = DiagnoseReport(
        checks=[DiagnoseCheck(id="ssh-client-config", status="fail", message="no config")],
        summary=DiagnoseSummary(),
    )
    result = _run(check_ssh, _box(tmp_path, client=cast(SbxApi, _ReportStub(report))))
    assert _status(result) == "warn"
    assert _action_code(result) == "health.action.setup_ssh"


def test_auth_fails_when_not_authenticated(tmp_path: Path) -> None:
    report = DiagnoseReport(
        checks=[DiagnoseCheck(id="authentication", status="fail", message="login")],
        summary=DiagnoseSummary(),
    )
    result = _run(check_auth, _box(tmp_path, client=cast(SbxApi, _ReportStub(report))))
    assert _status(result) == "fail"
    assert _action_code(result) == "health.action.login"


def test_policy_fails_without_deny_all(tmp_path: Path) -> None:
    report = DiagnoseReport(
        checks=[DiagnoseCheck(id="global-network-policy", status="pass", message="initialized")],
        summary=DiagnoseSummary(),
    )
    result = _run(check_policy, _box(tmp_path, client=cast(SbxApi, _ReportStub(report))))
    assert _status(result) == "fail"
    assert _action_code(result) == "health.action.set_policy"


def test_policy_decision_uses_status_and_parsed_mode_not_substring(tmp_path: Path) -> None:
    """Режим берётся из сообщения структурно; подстрока deny-all в чужом режиме не норма."""
    cases = [
        ("pass", "initialized (deny-all)", "ok"),
        ("pass", "initialized (allow-all); deny-all is disabled", "fail"),
        ("pass", "initialized (balanced)", "fail"),
        ("warn", "initialized (deny-all)", "fail"),
    ]
    for status, message, expected in cases:
        report = DiagnoseReport(
            checks=[DiagnoseCheck(id="global-network-policy", status=status, message=message)],
            summary=DiagnoseSummary(),
        )
        result = _run(check_policy, _box(tmp_path, client=cast(SbxApi, _ReportStub(report))))
        assert _status(result) == expected, (status, message)


def test_policy_substring_fallback_only_without_structured_mode(tmp_path: Path) -> None:
    """Сообщение без разобранного режима: подстрока deny-all остаётся запасным путём."""
    report = DiagnoseReport(
        checks=[
            DiagnoseCheck(id="global-network-policy", status="pass", message="deny-all is active")
        ],
        summary=DiagnoseSummary(),
    )
    result = _run(check_policy, _box(tmp_path, client=cast(SbxApi, _ReportStub(report))))
    assert _status(result) == "ok"


def test_policy_on_recorded_diagnose_fixture_is_deny_all(tmp_path: Path) -> None:
    """Записанный отчёт ``diagnose.json``: ответ проверки и разобранный режим deny-all."""
    report = _fake().diagnose()
    check = next(item for item in report.checks if item.id == "global-network-policy")
    assert check.status == "pass"
    assert check.message == "initialized (deny-all)"
    result = _run(check_policy, _box(tmp_path, client=_fake()))
    assert _status(result) == "ok"
    assert result.detail.code == "health.detail.policy_ok"


def test_daemon_fails_when_state_stopped(tmp_path: Path) -> None:
    stub = _VersionStub(
        VersionInfo(
            client=ClientVersion(version="v0.56.0"),
            server=ServerVersion(version="v0.56.0", state="stopped"),
        )
    )
    result = _run(check_daemon, _box(tmp_path, client=cast(SbxApi, stub)))
    assert _status(result) == "fail"
    assert _action_code(result) == "health.action.start_daemon"


def test_daemon_unknown_without_client(tmp_path: Path) -> None:
    result = _run(check_daemon, _box(tmp_path, client=None))
    assert _status(result) == "unknown"
    assert _code(result.detail) == "health.check.no_sbx"


# --- телеметрия -------------------------------------------------------------------


def test_telemetry_ok_on_fixture(tmp_path: Path) -> None:
    result = _run(check_telemetry, _box(tmp_path, client=_fake()))
    assert _status(result) == "ok"


def test_telemetry_on_warns(tmp_path: Path) -> None:
    stub = _SettingsStub([SettingEntry(key="telemetry.disabled", value=False, source="default")])
    result = _run(check_telemetry, _box(tmp_path, client=cast(SbxApi, stub)))
    assert _status(result) == "warn"
    assert _action_code(result) == "health.action.disable_telemetry"


# --- сборщик, реестр, прокси --------------------------------------------------------


def test_builder_unknown_without_provider(tmp_path: Path) -> None:
    result = _run(check_builder, _box(tmp_path, client=None))
    assert _status(result) == "unknown"


def test_builder_variants(tmp_path: Path) -> None:
    def box_with(status: BuilderStatus) -> _Box:
        return _box(tmp_path, client=None, builder=_BuilderStub(status))

    result = _run(
        check_builder, box_with(BuilderStatus(name="default", exists=True, running=False))
    )
    assert _status(result) == "warn"
    assert _action_code(result) == "health.action.bootstrap_builder"

    result = _run(check_builder, box_with(BuilderStatus(name="", exists=False, running=False)))
    assert _status(result) == "fail"

    result = _run(
        check_builder,
        box_with(BuilderStatus(name="desktop", exists=True, running=True, driver="docker")),
    )
    assert _status(result) == "ok"
    assert result.detail.params == {"name": "desktop"}


async def test_registry_unknown_without_network(tmp_path: Path) -> None:
    result = await _run_async(check_registry, _box(tmp_path, client=None))
    assert _status(result) == "unknown"
    assert _action_code(result) == "health.action.recheck"


async def test_registry_outcomes(tmp_path: Path) -> None:
    ok = _box(
        tmp_path,
        client=None,
        registry_probe=_Done(RegistryOutcome(status="ok", http_status=401)),
    )
    result = await _run_async(check_registry, ok, network=True)
    assert _status(result) == "ok"

    proxy = _box(
        tmp_path,
        client=None,
        registry_probe=_Done(RegistryOutcome(status="proxy", http_status=502)),
    )
    result = await _run_async(check_registry, proxy, network=True)
    assert _status(result) == "fail"
    assert _code(result.problem) == "health.problem.registry_proxy"

    network = _box(tmp_path, client=None, registry_probe=_Done(RegistryOutcome(status="network")))
    result = await _run_async(check_registry, network, network=True)
    assert _status(result) == "fail"
    assert _code(result.problem) == "health.problem.registry_network"

    crashing = _box(tmp_path, client=None, registry_probe=_raising_probe)
    result = await _run_async(check_registry, crashing, network=True)
    assert _status(result) == "fail"
    assert _code(result.problem) == "health.problem.registry_network"


async def test_proxy_variants(tmp_path: Path) -> None:
    def proxy_settings(value: str) -> SbxApi:
        return cast(
            SbxApi, _SettingsStub([SettingEntry(key="proxy", value=value, source="default")])
        )

    result = await _run_async(check_proxy, _box(tmp_path, client=None))
    assert _status(result) == "unknown"

    direct = _box(
        tmp_path,
        client=proxy_settings(""),
        registry_probe=_Done(RegistryOutcome(status="ok", http_status=401)),
    )
    result = await _run_async(check_proxy, direct, network=True)
    assert _status(result) == "ok"
    assert _code(result.detail) == "health.detail.proxy_direct"

    configured = _box(
        tmp_path,
        client=proxy_settings("http://corp-proxy:3128"),
        registry_probe=_Done(RegistryOutcome(status="ok", http_status=401)),
    )
    result = await _run_async(check_proxy, configured, network=True)
    assert _status(result) == "ok"
    assert _code(result.detail) == "health.detail.proxy_set"

    required = _box(
        tmp_path,
        client=proxy_settings(""),
        registry_probe=_Done(RegistryOutcome(status="network")),
    )
    result = await _run_async(check_proxy, required, network=True)
    assert _status(result) == "warn"
    assert _action_code(result) == "health.action.open_sbx_settings"

    satisfied = _box(
        tmp_path,
        client=proxy_settings("http://corp-proxy:3128"),
        registry_probe=_Done(RegistryOutcome(status="proxy", http_status=502)),
    )
    result = await _run_async(check_proxy, satisfied, network=True)
    assert _status(result) == "ok"


# --- библиотека, образы, диск, песочницы ---------------------------------------------


def test_library_and_images_ok_on_created_library(tmp_path: Path) -> None:
    box = _box(tmp_path, client=None)
    assert _status(_run(check_library, box)) == "ok"
    assert _status(_run(check_images, box)) == "ok"


def test_library_fail_without_current(tmp_path: Path) -> None:
    result = _run(check_library, _box(tmp_path, client=None, with_library=False))
    assert _status(result) == "fail"
    assert _action_code(result) == "health.action.open_library"


def test_broken_image_fails_images_check(tmp_path: Path) -> None:
    box = _box(tmp_path, client=None)
    images_dir = tmp_path / "lib" / "images"
    images_dir.mkdir(exist_ok=True)
    (images_dir / "tooling.yaml").write_text("schema: 1\ntools: [{}]\n", encoding="utf-8")
    result = _run(check_images, box)
    assert _status(result) == "fail"
    assert result.problem is not None
    assert "tooling" in str(result.problem.params["images"])
    assert _action_code(result) == "health.action.open_image"
    assert result.action is not None and result.action.params == {"image": "tooling"}


def test_disk_ok_and_fail(tmp_path: Path) -> None:
    ok = _box(tmp_path, client=None, disk_usage=lambda _p: (100, 10, 21 * 1024**3))
    assert _status(_run(check_disk, ok)) == "ok"

    low = _box(tmp_path, client=None, disk_usage=lambda _p: (100, 10, 1024))
    result = _run(check_disk, low)
    assert _status(result) == "fail"
    assert _action_code(result) == "health.action.free_space"
    assert result.problem is not None and result.problem.params == {"free": 1024}


def test_build_sandboxes_ok_on_fixture(tmp_path: Path) -> None:
    result = _run(check_build_sandboxes, _box(tmp_path, client=_fake()))
    assert _status(result) == "ok"


def test_build_sandboxes_warns_on_leftovers(tmp_path: Path) -> None:
    stub = _SandboxesStub(
        [
            SandboxSummary(name="sbx-kit-builder", status="running"),
            SandboxSummary(name="sbx-kit-build-3f", status="stopped"),
        ]
    )
    result = _run(check_build_sandboxes, _box(tmp_path, client=cast(SbxApi, stub)))
    assert _status(result) == "warn"
    assert result.problem is not None and result.problem.params == {"names": "sbx-kit-build-3f"}
    assert _action_code(result) == "health.action.open_sandboxes"


def test_build_sandboxes_includes_app_prefixes_and_respects_busy(tmp_path: Path) -> None:
    stub = _SandboxesStub(
        [
            SandboxSummary(name="sbx-kit-builder", status="running"),
            SandboxSummary(name="sbx-kit-build-3f", status="stopped"),
            SandboxSummary(name="sbxstudio-build-img-abc123", status="stopped"),
            SandboxSummary(name="sbxstudio-check-img-def456", status="stopped"),
            SandboxSummary(name="dotnet10", status="running"),
        ]
    )
    client = cast(SbxApi, stub)
    result = _run(check_build_sandboxes, _box(tmp_path, client=client))
    assert _status(result) == "warn"
    assert result.problem is not None
    assert result.problem.params == {
        "names": "sbx-kit-build-3f, sbxstudio-build-img-abc123, sbxstudio-check-img-def456"
    }

    # Пока активна операция, создающая песочницы приложения, остаются только sbx-kit-*.
    busy = _run(
        check_build_sandboxes,
        _box(tmp_path, client=client, sandboxes_busy=lambda: True),
    )
    assert _status(busy) == "warn"
    assert busy.problem is not None and busy.problem.params == {"names": "sbx-kit-build-3f"}

    idle = _run(
        check_build_sandboxes,
        _box(tmp_path, client=client, sandboxes_busy=lambda: False),
    )
    assert idle.problem is not None and idle.problem.params == result.problem.params


# --- прочие строки --------------------------------------------------------------------


def test_approvals_variants(tmp_path: Path) -> None:
    none = _box(tmp_path, client=None, approvals=lambda: [])
    assert _status(_run(check_approvals, none)) == "ok"

    pending = _box(tmp_path, client=None, approvals=lambda: [object(), object()])
    result = _run(check_approvals, pending)
    assert _status(result) == "warn"
    assert result.problem is not None and result.problem.params == {"count": 2}
    assert _action_code(result) == "health.action.open_approvals"


def test_certificates_variants(tmp_path: Path) -> None:
    empty = _box(tmp_path, client=None, certificates_dir=lambda: tmp_path / "certs")
    assert _status(_run(check_certificates, empty)) == "ok"

    certs = tmp_path / "certs"
    certs.mkdir(exist_ok=True)
    (certs / "soon.pem").write_text(_cert_pem(10), encoding="utf-8", newline="\n")
    expiring = _box(tmp_path, client=None, certificates_dir=lambda: certs)
    result = _run(check_certificates, expiring)
    assert _status(result) == "warn"
    assert _action_code(result) == "health.action.open_certificates"

    (certs / "old.pem").write_text(_cert_pem(-2), encoding="utf-8", newline="\n")
    expired = _box(tmp_path, client=None, certificates_dir=lambda: certs)
    result = _run(check_certificates, expired)
    assert _status(result) == "fail"

    unknown = _box(tmp_path, client=None, certificates_dir=lambda: None)
    result = _run(check_certificates, unknown)
    assert _status(result) == "unknown"


def test_profile_ports_variants(tmp_path: Path) -> None:
    """Порты профилей (T-3.14.19): свободны, заняты, своя песочница, нет sbx."""
    skipped = _run(check_profile_ports, _box(tmp_path, client=None))
    assert _status(skipped) == "skipped"
    none = _run(check_profile_ports, _box(tmp_path, client=_fake(), profile_ports=lambda: []))
    assert _status(none) == "ok"
    assert _code(none.detail) == "health.detail.profile_ports_none"

    def plans() -> list[ProfilePorts]:
        return [ProfilePorts(profile="opencode", sandbox="oc", ports=(4096, 18080))]

    no_sbx = _run(check_profile_ports, _box(tmp_path, client=None, profile_ports=plans))
    assert _status(no_sbx) == "unknown"
    assert _code(no_sbx.detail) == "health.check.no_sbx"

    # Список песочниц не прочитан — состояние неизвестно, не «свободно».
    failed = _run(
        check_profile_ports,
        _box(
            tmp_path,
            client=cast(SbxApi, _FailingSandboxes()),
            profile_ports=plans,
        ),
    )
    assert _status(failed) == "unknown"
    assert _code(failed.detail) == "health.check.failed"

    stopped = _box(
        tmp_path,
        client=cast(SbxApi, _SandboxesStub([SandboxSummary(name="dotnet10", status="stopped")])),
        profile_ports=plans,
        port_checker=lambda _port: False,
    )
    free = _run(check_profile_ports, stopped)
    assert _status(free) == "ok"
    assert free.detail.params == {"count": 1}
    assert free.action is None

    busy = _run(
        check_profile_ports,
        _box(
            tmp_path,
            client=cast(
                SbxApi, _SandboxesStub([SandboxSummary(name="dotnet10", status="stopped")])
            ),
            profile_ports=plans,
            port_checker=lambda port: port == 18080,
        ),
    )
    assert _status(busy) == "warn"
    assert _code(busy.problem) == "health.problem.profile_ports"
    assert busy.problem is not None
    assert busy.problem.params == {
        "profile": "opencode",
        "port": 18080,
        "profiles": "opencode (18080)",
        "count": 1,
    }
    assert busy.action is None

    # Своя работающая песочница уже держит свои порты — не проблема.
    running = _box(
        tmp_path,
        client=cast(
            SbxApi, _SandboxesStub([SandboxSummary(name="oc", status="running", agent="opencode")])
        ),
        profile_ports=plans,
        port_checker=lambda _port: True,
    )
    result = _run(check_profile_ports, running)
    assert _status(result) == "ok"
    assert _code(result.detail) == "health.detail.profile_ports_running"
    assert result.detail.params == {"count": 1}

    demo = _run(
        check_profile_ports,
        _box(tmp_path, client=_fake(), demo=True, profile_ports=lambda: []),
    )
    assert _status(demo) == "ok"
    assert _code(demo.detail) == "health.detail.profile_ports_none"


def test_server_password_variants(tmp_path: Path) -> None:
    """Пароль сервера агента (T-3.14.19): есть, нет (внешний), неизвестно."""
    skipped = _run(check_server_password, _box(tmp_path, client=None))
    assert _status(skipped) == "skipped"
    none = _run(
        check_server_password,
        _box(tmp_path, client=_fake(), server_passwords=_PasswordStub()),
    )
    assert _status(none) == "ok"
    assert _code(none.detail) == "health.detail.server_password_none"

    stub = _SandboxesStub([SandboxSummary(name="oc", status="running", agent="opencode")])
    ok = _run(
        check_server_password,
        _box(
            tmp_path,
            client=cast(SbxApi, stub),
            server_passwords=_PasswordStub({"oc": True}, {"oc": "p1"}),
        ),
    )
    assert _status(ok) == "ok"
    assert ok.detail.params == {"count": 1}

    # Внешний пароль приложением не сохранён — тот же случай stored=False.
    missing = _run(
        check_server_password,
        _box(
            tmp_path,
            client=cast(SbxApi, stub),
            server_passwords=_PasswordStub({"oc": False}, {"oc": "p1"}),
        ),
    )
    assert _status(missing) == "warn"
    assert _code(missing.problem) == "health.problem.server_password"
    assert missing.problem is not None
    assert missing.problem.params == {"sandboxes": "oc", "count": 1}
    assert _action_code(missing) == "health.action.set_server_password"
    assert missing.action is not None and missing.action.params == {"profile": "p1"}

    # Песочница без профиля: действие остаётся переходом к списку профилей.
    no_profile = _run(
        check_server_password,
        _box(
            tmp_path,
            client=cast(SbxApi, stub),
            server_passwords=_PasswordStub({"oc": False}),
        ),
    )
    assert _status(no_profile) == "warn"
    assert no_profile.action is not None and no_profile.action.params == {}

    stopped = _run(
        check_server_password,
        _box(
            tmp_path,
            client=cast(
                SbxApi,
                _SandboxesStub([SandboxSummary(name="oc", status="stopped", agent="opencode")]),
            ),
            server_passwords=_PasswordStub({"oc": False}),
        ),
    )
    assert _status(stopped) == "ok"
    assert _code(stopped.detail) == "health.detail.server_password_none"

    shell = _run(
        check_server_password,
        _box(
            tmp_path,
            client=cast(
                SbxApi,
                _SandboxesStub([SandboxSummary(name="oc", status="running", agent="shell")]),
            ),
            server_passwords=_PasswordStub({"oc": False}),
        ),
    )
    assert _status(shell) == "ok"
    assert _code(shell.detail) == "health.detail.server_password_none"

    unknown = _run(
        check_server_password,
        _box(
            tmp_path,
            client=cast(SbxApi, stub),
            server_passwords=_PasswordStub({"oc": None}),
        ),
    )
    assert _status(unknown) == "unknown"
    assert _code(unknown.detail) == "health.detail.server_password_unknown"
    assert unknown.detail.params == {"sandboxes": "oc", "count": 1}

    no_sbx = _run(
        check_server_password,
        _box(tmp_path, client=None, server_passwords=_PasswordStub({"oc": True})),
    )
    assert _status(no_sbx) == "unknown"
    assert _code(no_sbx.detail) == "health.check.no_sbx"

    multi = _run(
        check_server_password,
        _box(
            tmp_path,
            client=cast(
                SbxApi,
                _SandboxesStub(
                    [
                        SandboxSummary(name="oc", status="running", agent="opencode"),
                        SandboxSummary(name="oc2", status="running", agent="opencode"),
                    ]
                ),
            ),
            server_passwords=_PasswordStub({"oc": False, "oc2": False}, {"oc": "p1"}),
        ),
    )
    assert _status(multi) == "warn"
    assert multi.problem is not None and multi.problem.params == {
        "sandboxes": "oc, oc2",
        "count": 2,
    }
    assert multi.action is not None and multi.action.params == {}

    demo = _run(
        check_server_password,
        _box(tmp_path, client=_fake(), demo=True, server_passwords=_PasswordStub()),
    )
    assert _status(demo) == "ok"
    assert _code(demo.detail) == "health.detail.server_password_none"


def test_sandbox_certificates_variants(tmp_path: Path) -> None:
    """Сертификаты в песочницах (T-3.14.19): установлены, не хватает, нет данных."""

    def states(
        *,
        sandbox: str = "demo",
        required: tuple[str, ...] = ("corp-ca",),
        installed: tuple[str, ...] = ("corp-ca",),
    ) -> list[SandboxCertificatesState]:
        return [SandboxCertificatesState(sandbox=sandbox, required=required, installed=installed)]

    no_library = _run(
        check_sandbox_certificates,
        _box(tmp_path, client=_fake(), with_library=False, sandbox_certificates=states),
    )
    assert _status(no_library) == "unknown"
    assert _code(no_library.detail) == "health.detail.no_library"

    skipped = _run(check_sandbox_certificates, _box(tmp_path, client=_fake()))
    assert _status(skipped) == "skipped"

    none = _run(
        check_sandbox_certificates,
        _box(tmp_path, client=_fake(), sandbox_certificates=lambda: []),
    )
    assert _status(none) == "ok"
    assert _code(none.detail) == "health.detail.sandbox_certificates_none"

    ok = _run(
        check_sandbox_certificates,
        _box(
            tmp_path,
            client=_fake(),
            sandbox_certificates=lambda: states(
                required=("a", "b"), installed=("a", "b", "manual")
            ),
        ),
    )
    assert _status(ok) == "ok"
    assert ok.detail.params == {"count": 1}

    missing = _run(
        check_sandbox_certificates,
        _box(
            tmp_path,
            client=_fake(),
            sandbox_certificates=lambda: states(
                sandbox="demo", required=("a", "b"), installed=("a",)
            ),
        ),
    )
    assert _status(missing) == "warn"
    assert _code(missing.problem) == "health.problem.sandbox_certificates"
    assert missing.problem is not None
    assert missing.problem.params == {"sandboxes": "demo: b", "count": 1}
    assert _action_code(missing) == "health.action.open_certificates"
    assert missing.action is not None and missing.action.params == {"sandbox": "demo"}

    two = _run(
        check_sandbox_certificates,
        _box(
            tmp_path,
            client=_fake(),
            sandbox_certificates=lambda: (
                states(sandbox="one", installed=()) + states(sandbox="two", installed=())
            ),
        ),
    )
    assert _status(two) == "warn"
    assert two.problem is not None
    assert two.problem.params == {"sandboxes": "one: corp-ca; two: corp-ca", "count": 2}
    assert two.action is not None and two.action.params == {}

    no_sbx = _run(
        check_sandbox_certificates,
        _box(tmp_path, client=None, sandbox_certificates=states),
    )
    assert _status(no_sbx) == "unknown"
    assert _code(no_sbx.detail) == "health.check.no_sbx"

    demo = _run(
        check_sandbox_certificates,
        _box(tmp_path, client=_fake(), demo=True, sandbox_certificates=lambda: []),
    )
    assert _status(demo) == "ok"
    assert _code(demo.detail) == "health.detail.sandbox_certificates_none"


def test_skipped_rows_reported(tmp_path: Path) -> None:
    box = _box(tmp_path, client=None)
    for provider in (
        check_profile_ports,
        check_server_password,
        check_sandbox_certificates,
    ):
        result = _run(provider, box)
        assert _status(result) == "skipped", provider


def test_stores_variants(tmp_path: Path) -> None:
    assert _status(_run(check_stores, _box(tmp_path))) == "skipped"
    empty = _run(check_stores, _box(tmp_path, stores=lambda: []))
    assert _status(empty) == "ok"
    assert empty.detail.code == "health.detail.stores_none"

    ok = _run(
        check_stores,
        _box(
            tmp_path,
            stores=lambda: [
                StoreHealth("a", "A", True, True),
                StoreHealth("b", "B", False, None),
            ],
        ),
    )
    assert _status(ok) == "ok"
    assert ok.detail.code == "health.detail.stores_ok"
    assert ok.detail.params == {"count": 2}

    missing = _run(
        check_stores, _box(tmp_path, stores=lambda: [StoreHealth("a", "A", True, False)])
    )
    assert _status(missing) == "fail"
    assert missing.problem is not None and missing.problem.params == {"stores": "A"}
    assert _action_code(missing) == "health.action.open_stores"

    unknown = _run(check_stores, _box(tmp_path, stores=lambda: [StoreHealth("a", "A", True, None)]))
    assert _status(unknown) == "unknown"
    assert _action_code(unknown) == "health.action.open_stores"


def test_provider_list_matches_table_6_6() -> None:
    """Порядок проверок — таблица 6.6: список стабильный и полный."""
    assert [check_id for check_id, _provider in build_providers()] == [
        "sbx-path",
        "sbx-version",
        "daemon",
        "auth",
        "virtualization",
        "policy",
        "telemetry",
        "ssh",
        "builder",
        "registry",
        "proxy",
        "library",
        "images",
        "disk",
        "build-sandboxes",
        "profile-ports",
        "server-password",
        "approvals",
        "certificates",
        "sandbox-certificates",
        "stores",
        # Уровень журнала демона (T-3.6.4) добавлен в конец перечня.
        "log_level",
        # Сверка с профилем компании (T-3.14.18) — в конец перечня.
        "company-profile",
    ]
