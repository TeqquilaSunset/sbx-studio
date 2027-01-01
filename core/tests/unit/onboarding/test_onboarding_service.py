"""Служба мастера: живые факты шагов из кеша «Доктора» и стартовая библиотека."""

from __future__ import annotations

from pathlib import Path
from typing import cast

import pytest

from sbx_studio.diagnostics.health import HealthDeps, HealthService
from sbx_studio.events.bus import EventBus
from sbx_studio.library.service import LibraryService
from sbx_studio.onboarding.service import OnboardingService
from sbx_studio.ops.engine import OperationEngine
from sbx_studio.ops.history import OperationHistory
from sbx_studio.ops.logs import OperationLogs
from sbx_studio.profiles.models import ProfileRequest
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.providers.service import ProviderService
from sbx_studio.sbx.client import SbxApi
from sbx_studio.sbx.fake import FakeSbx
from sbx_studio.sbx.fixtures import RecordStore
from sbx_studio.sbx.models import (
    CustomSecretInfo,
    DiagnoseCheck,
    DiagnoseReport,
    DiagnoseSummary,
    SecretInfo,
    SecretsList,
    ServerVersion,
    VersionInfo,
)
from sbx_studio.shared.problems import CodeError
from sbx_studio.shared.scrubber import SecretScrubber
from sbx_studio.store.settings import SettingsStore

FIXTURES = Path(__file__).resolve().parents[4] / "fixtures" / "sbx"


def _engine(tmp_path: Path) -> OperationEngine:
    return OperationEngine(
        EventBus(),
        OperationLogs(tmp_path),
        OperationHistory(tmp_path),
        SecretScrubber(),
    )


def _full_mode_settings(tmp_path: Path) -> SettingsStore:
    """Настройки существующей установки в полном режиме (чистая — режим сотрудника)."""
    settings = SettingsStore(tmp_path / "settings.json")
    settings.update(lambda data: setattr(data, "simple_interface", False))
    return settings


async def test_view_reports_live_facts_from_health_cache(tmp_path: Path) -> None:
    settings = _full_mode_settings(tmp_path)
    library = LibraryService(settings)
    info = library.create_library(tmp_path / "starter", "Старт")
    fake = FakeSbx(RecordStore(FIXTURES))
    health = HealthService(
        HealthDeps(
            library=library,
            data_dir=tmp_path,
            client=fake,
            client_path="C:/tools/sbx.exe",
            disk_usage=lambda _path: (100, 10, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    service = OnboardingService(
        settings=settings,
        health=health,
        library=library,
        client=fake,
        engine=_engine(tmp_path),
    )

    view = await service.view()

    assert view.state.started is False
    assert view.state.completed is False
    assert view.next_step == "sbx"
    by_id = {step.id: step for step in view.steps}
    assert [step.id for step in view.steps] == [
        "sbx",
        "install",
        "login",
        "ssh",
        "policy",
        "telemetry",
        "library",
        "image",
        "key",
        "profile",
    ]
    assert by_id["sbx"].data == {
        "found": True,
        "path": None,
        "clientVersion": "v0.56.0",
        "verified": True,
        "verifiedRange": "0.55.2-0.57.0",
    }
    assert by_id["install"].data is True
    assert by_id["login"].data == "authenticated"
    assert by_id["ssh"].data == {"configured": True}
    assert by_id["policy"].data == "deny-all"
    assert by_id["telemetry"].data == {"disabled": True}
    assert by_id["library"].data == {
        "connected": True,
        "id": info.id,
        "name": "Старт",
    }
    assert by_id["image"].data == {"count": 1}
    assert by_id["key"].data == {"providers": [], "total": 0, "withKey": 0}
    assert by_id["profile"].data == {"profiles": 0, "images": 1}


async def test_view_without_library_and_without_client(tmp_path: Path) -> None:
    settings = _full_mode_settings(tmp_path)
    library = LibraryService(settings)
    health = HealthService(
        HealthDeps(
            library=library,
            data_dir=tmp_path,
            client=None,
            disk_usage=lambda _path: (100, 10, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    service = OnboardingService(
        settings=settings,
        health=health,
        library=library,
        client=None,
        engine=_engine(tmp_path),
    )
    view = await service.view()
    by_id = {step.id: step for step in view.steps}
    assert by_id["sbx"].data == {
        "found": False,
        "path": None,
        "clientVersion": None,
        "verified": False,
        "verifiedRange": None,
    }
    assert by_id["install"].data is None
    assert by_id["login"].data == "unknown"
    assert by_id["ssh"].data == {"configured": False}
    assert by_id["policy"].data == "unknown"
    assert by_id["telemetry"].data == {"disabled": None}
    assert by_id["library"].data == {"connected": False, "id": None, "name": None}
    assert by_id["image"].data == {"count": 0}
    assert by_id["key"].data == {"providers": [], "total": 0, "withKey": 0}
    assert by_id["profile"].data == {"profiles": 0, "images": 0}


async def test_profile_step_counts_profiles_and_images_and_can_be_skipped(
    tmp_path: Path,
) -> None:
    settings = _full_mode_settings(tmp_path)
    library = LibraryService(settings)
    library.create_library(tmp_path / "starter", "Старт")
    profiles = ProfileService(
        store=ProfileStore(tmp_path / "data"),
        settings=settings,
        library=library,
    )
    profiles.create(ProfileRequest(id="one", image="opencode"))
    health = HealthService(
        HealthDeps(library=library, data_dir=tmp_path, disk_usage=lambda _p: (1, 0, 50))
    )
    service = OnboardingService(
        settings=settings,
        health=health,
        library=library,
        client=None,
        engine=_engine(tmp_path),
        profiles=profiles,
    )

    view = await service.view()
    by_id = {step.id: step for step in view.steps}

    assert by_id["profile"].data == {"profiles": 1, "images": 1}
    skipped = service.set_step("profile", "skipped")
    assert skipped.steps["profile"].status == "skipped"
    assert skipped.steps["profile"].at is not None


class _SecretsStub:
    """Клиент ``sbx`` с подменённым ответом ``secret ls --json`` для шага `key`."""

    def __init__(self, listing: SecretsList) -> None:
        self.listing = listing

    def list_secrets(self, sandbox: str | None = None, *, on_output: object = None) -> SecretsList:
        del sandbox, on_output
        return self.listing


def _write_provider_doc(
    library: LibraryService,
    name: str,
    *,
    env: str | None = None,
    host: str | None = None,
) -> None:
    """Документ провайдера с переменной ключа или хостом привязки."""
    lines = [
        "schema: 1",
        f"title: {name}",
        f"endpoint: https://{name}.example.test/v1",
    ]
    if env is not None:
        lines += ["auth:", "  secret:", f"    env: {env}"]
    elif host is not None:
        lines += ["auth:", "  secret:", f"    host: {host}"]
    path = library.current().root / "providers" / f"{name}.yaml"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _key_health(library: LibraryService, tmp_path: Path) -> HealthService:
    return HealthService(
        HealthDeps(library=library, data_dir=tmp_path, disk_usage=lambda _p: (1, 0, 50))
    )


async def test_key_step_reports_provider_keys(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "starter", "Старт")
    _write_provider_doc(library, "corp", env="CORP_API_KEY")
    _write_provider_doc(library, "hosted", host="api.anthropic.com")
    stub = _SecretsStub(
        SecretsList(
            secrets=[
                SecretInfo(scope="global", type="service", name="anthropic", secret="(stored)")
            ],
            custom_secrets=[CustomSecretInfo(scope="global", env="CORP_API_KEY", value="(stored)")],
        )
    )
    client = cast(SbxApi, stub)
    service = OnboardingService(
        settings=settings,
        health=_key_health(library, tmp_path),
        library=library,
        client=client,
        engine=_engine(tmp_path),
        providers=ProviderService(engine=_engine(tmp_path), library=library, client=client),
    )

    view = await service.view()

    by_id = {step.id: step for step in view.steps}
    assert by_id["key"].data == {
        "providers": [
            {"name": "corp", "title": "corp", "keyPresent": True},
            {"name": "hosted", "title": "hosted", "keyPresent": True},
        ],
        "total": 2,
        "withKey": 2,
    }

    # Ключей нет: переменная не записана, сервисный ключ снят — шаг это показывает.
    stub.listing = SecretsList()
    view = await service.view()
    by_id = {step.id: step for step in view.steps}
    assert by_id["key"].data == {
        "providers": [
            {"name": "corp", "title": "corp", "keyPresent": False},
            {"name": "hosted", "title": "hosted", "keyPresent": False},
        ],
        "total": 2,
        "withKey": 0,
    }


async def test_key_step_without_client_reports_null_key_present(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "starter", "Старт")
    _write_provider_doc(library, "corp", env="CORP_API_KEY")
    service = OnboardingService(
        settings=settings,
        health=_key_health(library, tmp_path),
        library=library,
        client=None,
        engine=_engine(tmp_path),
        providers=ProviderService(engine=_engine(tmp_path), library=library, client=None),
    )

    view = await service.view()

    by_id = {step.id: step for step in view.steps}
    assert by_id["key"].data == {
        "providers": [{"name": "corp", "title": "corp", "keyPresent": None}],
        "total": 1,
        "withKey": 0,
    }


async def test_key_step_without_current_library_is_empty(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "starter", "Старт")
    # Служба провайдеров смотрит в хранилище без текущей библиотеки: ошибка
    # чтения не ломает view() — шаг показывает пустой список.
    empty_library = LibraryService(SettingsStore(tmp_path / "empty-settings.json"))
    service = OnboardingService(
        settings=settings,
        health=_key_health(library, tmp_path),
        library=library,
        client=None,
        engine=_engine(tmp_path),
        providers=ProviderService(engine=_engine(tmp_path), library=empty_library, client=None),
    )

    view = await service.view()

    by_id = {step.id: step for step in view.steps}
    assert by_id["key"].data == {"providers": [], "total": 0, "withKey": 0}


def test_create_library_makes_it_current(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    first = library.create_library(tmp_path / "first", "Первая")
    health = HealthService(
        HealthDeps(library=library, data_dir=tmp_path, disk_usage=lambda _p: (1, 0, 50))
    )
    service = OnboardingService(
        settings=settings,
        health=health,
        library=library,
        client=None,
        engine=_engine(tmp_path),
    )
    ref = service.create_library(tmp_path / "starter")
    assert ref.path == str(tmp_path / "starter")
    assert ref.name == "starter"
    assert library.current().id == ref.id
    assert library.current().id != first.id
    assert (tmp_path / "starter" / "library.yaml").is_file()


def test_create_library_rejects_non_empty_folder(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    health = HealthService(
        HealthDeps(library=library, data_dir=tmp_path, disk_usage=lambda _p: (1, 0, 50))
    )
    service = OnboardingService(
        settings=settings,
        health=health,
        library=library,
        client=None,
        engine=_engine(tmp_path),
    )
    busy = tmp_path / "busy"
    busy.mkdir()
    (busy / "file.txt").write_text("x", encoding="utf-8")
    with pytest.raises(CodeError) as caught:
        service.create_library(busy)
    assert caught.value.body.code == "library.not_empty"


class _SshDiagnoseStub:
    """Подменённый клиент: только ``diagnose`` с заданной проверкой SSH."""

    def __init__(self, status: str) -> None:
        self._status = status

    def diagnose(self, *, on_output: object = None) -> DiagnoseReport:
        del on_output
        return DiagnoseReport(
            checks=[
                DiagnoseCheck(id="ssh-client-config", status=self._status, message="ssh config")
            ],
            summary=DiagnoseSummary(),
        )

    def version(self, *, on_output: object = None) -> VersionInfo:
        del on_output
        return VersionInfo(server=ServerVersion(state="running", version="v0.56.0"))


async def test_view_reports_ssh_not_configured_when_check_is_not_pass(tmp_path: Path) -> None:
    settings = _full_mode_settings(tmp_path)
    library = LibraryService(settings)
    stub = _SshDiagnoseStub("fail")
    health = HealthService(
        HealthDeps(
            library=library,
            data_dir=tmp_path,
            client=cast(SbxApi, stub),
            disk_usage=lambda _path: (100, 10, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    service = OnboardingService(
        settings=settings,
        health=health,
        library=library,
        client=cast(SbxApi, stub),
        engine=_engine(tmp_path),
    )
    view = await service.view()
    by_id = {step.id: step for step in view.steps}
    assert by_id["ssh"].data == {"configured": False}


async def test_view_employee_mode_has_five_steps_and_store_count(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "starter", "Старт")
    fake = FakeSbx(RecordStore(FIXTURES))
    health = HealthService(
        HealthDeps(
            library=library,
            data_dir=tmp_path,
            client=fake,
            client_path="C:/tools/sbx.exe",
            disk_usage=lambda _path: (100, 10, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    service = OnboardingService(
        settings=settings,
        health=health,
        library=library,
        client=fake,
        engine=_engine(tmp_path),
    )
    settings.update(lambda data: setattr(data, "simple_interface", True))
    stores_dir = tmp_path / "starter" / "stores"
    stores_dir.mkdir(parents=True, exist_ok=True)
    (stores_dir / "corp.yaml").write_text(
        "schema: 1\n"
        "title: Корпоративный Nexus\n"
        "kind: oci\n"
        'endpoint: "nexus.corp.local:8443"\n'
        'namespace: "sbx"\n'
        "auth:\n"
        "  method: anonymous\n",
        encoding="utf-8",
    )

    view = await service.view()

    assert [step.id for step in view.steps] == ["sbx", "install", "login", "store", "key"]
    by_id = {step.id: step for step in view.steps}
    assert by_id["store"].status == "pending"
    assert by_id["store"].data == {"count": 1}
    assert view.next_step == "sbx"
    assert "store" in view.state.steps


async def test_employee_mode_store_step_marked_done_advances_to_key(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library.create_library(tmp_path / "starter", "Старт")
    health = HealthService(
        HealthDeps(
            library=library,
            data_dir=tmp_path,
            client=None,
            disk_usage=lambda _path: (100, 10, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    service = OnboardingService(
        settings=settings,
        health=health,
        library=library,
        client=None,
        engine=_engine(tmp_path),
    )
    settings.update(lambda data: setattr(data, "simple_interface", True))
    for step_id in ("sbx", "install", "login"):
        service.set_step(step_id, "done")
    state = service.set_step("store", "done")
    assert state.steps["store"].status == "done"
    assert state.steps["store"].at is not None
    view = await service.view()
    assert view.next_step == "key"


def _employee_service(
    tmp_path: Path, *, simple: bool
) -> tuple[SettingsStore, LibraryService, OnboardingService]:
    settings = SettingsStore(tmp_path / "settings.json")
    settings.update(lambda data: setattr(data, "simple_interface", simple))
    library = LibraryService(settings)
    health = HealthService(
        HealthDeps(
            library=library,
            data_dir=tmp_path,
            client=None,
            disk_usage=lambda _path: (100, 10, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    service = OnboardingService(
        settings=settings,
        health=health,
        library=library,
        client=None,
        engine=_engine(tmp_path),
    )
    return settings, library, service


async def test_employee_mode_view_creates_starter_library_once(tmp_path: Path) -> None:
    settings, library, service = _employee_service(tmp_path, simple=True)

    view = await service.view()

    root = tmp_path / "library"
    assert (root / "library.yaml").is_file()
    assert (root / "images" / "opencode.yaml").is_file()
    refs = settings.data.libraries
    assert len(refs) == 1
    assert refs[0].path == str(root)
    assert settings.data.current_library == refs[0].id
    assert library.current().id == refs[0].id
    assert [step.id for step in view.steps] == ["sbx", "install", "login", "store", "key"]
    by_id = {step.id: step for step in view.steps}
    assert by_id["store"].data == {"count": 0}

    # Повторное чтение мастера вторую библиотеку не создаёт
    await service.view()
    assert len(settings.data.libraries) == 1


async def test_employee_mode_view_creates_library_when_wizard_completed(tmp_path: Path) -> None:
    settings, library, service = _employee_service(tmp_path, simple=True)
    settings.update(
        lambda data: setattr(
            data,
            "onboarding",
            {
                "started": True,
                "completed": True,
                "completedAt": "2027-01-01T10:00:00.000Z",
                "steps": {},
            },
        )
    )

    view = await service.view()

    assert (tmp_path / "library" / "library.yaml").is_file()
    assert len(settings.data.libraries) == 1
    assert view.next_step is None
    assert library.current().root == tmp_path / "library"


async def test_employee_mode_keeps_existing_library(tmp_path: Path) -> None:
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    existing = library.create_library(tmp_path / "custom", "Своя")
    settings.update(lambda data: setattr(data, "simple_interface", True))
    health = HealthService(
        HealthDeps(
            library=library,
            data_dir=tmp_path,
            client=None,
            disk_usage=lambda _path: (100, 10, 50 * 1024**3),
            which=lambda _name: None,
        )
    )
    service = OnboardingService(
        settings=settings,
        health=health,
        library=library,
        client=None,
        engine=_engine(tmp_path),
    )

    await service.view()

    assert not (tmp_path / "library").exists()
    assert [ref.id for ref in settings.data.libraries] == [existing.id]
    assert settings.data.current_library == existing.id


async def test_full_mode_view_does_not_create_starter_library(tmp_path: Path) -> None:
    settings, _, service = _employee_service(tmp_path, simple=False)

    view = await service.view()

    assert not (tmp_path / "library").exists()
    assert settings.data.libraries == []
    assert [step.id for step in view.steps] == [
        "sbx",
        "install",
        "login",
        "ssh",
        "policy",
        "telemetry",
        "library",
        "image",
        "key",
        "profile",
    ]
    by_id = {step.id: step for step in view.steps}
    assert by_id["library"].data == {"connected": False, "id": None, "name": None}


async def test_employee_mode_failed_creation_does_not_break_view_and_set_step(
    tmp_path: Path,
) -> None:
    settings, _, service = _employee_service(tmp_path, simple=True)
    # Каталог данных недоступен для библиотеки: на месте папки — файл
    (tmp_path / "library").write_text("not a directory", encoding="utf-8")

    view = await service.view()

    assert [step.id for step in view.steps] == ["sbx", "install", "login", "store", "key"]
    by_id = {step.id: step for step in view.steps}
    assert by_id["store"].data == {"count": 0}
    assert settings.data.libraries == []
    assert settings.data.current_library is None

    # Отметка шага тоже не падает на ошибке создания библиотеки
    state = service.set_step("sbx", "done")
    assert state.steps["sbx"].status == "done"
