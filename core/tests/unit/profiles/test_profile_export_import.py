"""Экспорт и импорт профиля файлом (FR-PRF-12): без пароля, с предупреждениями."""

from __future__ import annotations

from pathlib import Path

import pytest

from sbx_studio import __version__
from sbx_studio.library.service import LibraryService
from sbx_studio.profiles.models import (
    ProfileExport,
    ProfileLibraryRef,
    ProfileRequest,
    ProfileSandbox,
    ProfileServer,
    ProfileWorkspaces,
)
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.shared.models import utcnow
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import SettingsStore

from .fakes import FakeCredentials, make_profile

MARKER = "SECRET-MARKER-export-import-0123456789"
DEFAULT_LIBRARY = ProfileLibraryRef(id="lib-00000001", name="Тест")


def make_service(
    tmp_path: Path,
    *,
    with_library: bool = True,
    create_library: bool = True,
    credentials: FakeCredentials | None = None,
    subdir: str = "data",
) -> tuple[ProfileService, ProfileStore, SettingsStore, LibraryService, str | None]:
    data_dir = tmp_path / subdir
    settings = SettingsStore(tmp_path / "settings.json")
    library = LibraryService(settings)
    library_id: str | None = None
    if with_library and create_library:
        library_id = library.create_library(tmp_path / "lib", "Тест").id
    elif with_library:
        library_id = library.current().id
    store = ProfileStore(data_dir)
    service = ProfileService(
        store=store,
        settings=settings,
        credentials=credentials.as_store() if credentials is not None else None,
        library=library,
    )
    return service, store, settings, library, library_id


def create_demo(service: ProfileService) -> None:
    service.create(
        ProfileRequest(
            id="demo",
            title="Демо",
            image="opencode",
            sandbox=ProfileSandbox(
                name="sbx1",
                mode="server",
                workspaces=ProfileWorkspaces(primary="C:/work/demo"),
            ),
            server=ProfileServer(port=4096),
        )
    )


def document_for(
    *,
    schema: int = 1,
    profile: ProfileRequest | None = None,
    library: ProfileLibraryRef | None = DEFAULT_LIBRARY,
) -> ProfileExport:
    return ProfileExport(
        schema=schema,
        exported_at=utcnow(),
        app_version="0.1.0.dev0",
        library=library,
        profile=profile or ProfileRequest(id="imported", title="Импорт", image="opencode"),
    )


def test_export_contains_profile_without_password_and_with_library_ref(
    tmp_path: Path,
) -> None:
    service, _store, settings, _library, library_id = make_service(tmp_path)
    # Пароль лежит в файле профиля — так выбрано настройкой приложения
    settings.update(lambda data: setattr(data, "server_password_store", "file"))
    create_demo(service)
    service.replace_password("demo", MARKER)
    profile_file = tmp_path / "data" / "profiles" / "demo.yaml"
    assert MARKER in profile_file.read_text(encoding="utf-8")

    exported = service.export("demo")

    assert exported.schema == 1
    assert exported.app_version == __version__
    assert exported.library is not None
    assert exported.library.id == library_id
    assert exported.library.name == "Тест"
    assert exported.exported_at.tzinfo is not None
    assert exported.profile.id == "demo"
    assert exported.profile.title == "Демо"
    assert exported.profile.image == "opencode"
    assert exported.profile.sandbox.name == "sbx1"
    assert exported.profile.server.password is None
    assert exported.profile.server.credential_ref is None
    payload = exported.model_dump_json(by_alias=True)
    assert MARKER not in payload
    assert "password" not in payload
    data = exported.model_dump(mode="json", by_alias=True)
    assert set(data) == {"schema", "exportedAt", "appVersion", "library", "profile"}
    assert set(data["profile"]["server"]) == {"port"}

    with pytest.raises(CodeError) as missing:
        service.export("absent")
    assert missing.value.body.code == "profile.not_found"
    with pytest.raises(CodeError) as invalid:
        service.export("Bad_ID")
    assert invalid.value.body.code == "profile.id_invalid"


def test_export_without_local_library_has_null_library(tmp_path: Path) -> None:
    service, store, _settings, _library, _library_id = make_service(tmp_path)
    store.create(make_profile("demo").model_copy(update={"library": "lib-deadbeef"}))

    exported = service.export("demo")

    assert exported.library is None


def test_import_roundtrip_and_overrides(tmp_path: Path) -> None:
    service, _store, _settings, _library, library_id = make_service(tmp_path)
    create_demo(service)
    exported = service.export("demo")

    imported = service.import_document(exported, new_id="imported")

    assert imported.warnings == []
    assert imported.view.profile.id == "imported"
    assert imported.view.profile.title == "Демо"
    assert imported.view.profile.library == library_id
    assert imported.view.profile.image == "opencode"
    assert imported.view.profile.sandbox.name == "sbx1"
    assert imported.view.profile.created_at is not None
    assert imported.view.profile.updated_at is not None

    with pytest.raises(CodeError) as occupied:
        service.import_document(exported, new_id="imported")
    assert occupied.value.body.code == "profile.already_exists"
    assert occupied.value.body.params["id"] == "imported"

    # Без new_id берётся идентификатор из файла; в другом каталоге он свободен.
    other, _store2, _settings2, _library2, _id2 = make_service(
        tmp_path, subdir="other-data", create_library=False
    )
    fresh = other.import_document(exported)
    assert fresh.view.profile.id == "demo"
    assert fresh.view.profile.title == "Демо"
    assert fresh.warnings == []


def test_import_rejects_unsupported_schema_with_details(tmp_path: Path) -> None:
    service, store, _settings, _library, _library_id = make_service(tmp_path)

    with pytest.raises(CodeError) as wrong_document:
        service.import_document(document_for(schema=2))
    assert wrong_document.value.body.code == "profile.export_invalid"
    assert len(wrong_document.value.body.details) == 1
    detail = wrong_document.value.body.details[0]
    assert detail.code == "profile.export.schema"
    assert detail.key == "schema"
    assert detail.params["schema"] == 2

    with pytest.raises(CodeError) as wrong_profile:
        service.import_document(
            document_for(profile=ProfileRequest(schema=2, id="x", image="opencode"))
        )
    assert wrong_profile.value.body.code == "profile.export_invalid"
    assert wrong_profile.value.body.details[0].key == "profile.schema"
    assert store.list() == []


def test_import_validates_id(tmp_path: Path) -> None:
    service, store, _settings, _library, _library_id = make_service(tmp_path)

    with pytest.raises(CodeError) as required:
        service.import_document(document_for(profile=ProfileRequest(image="opencode")))
    assert required.value.body.code == "profile.id_invalid"
    assert required.value.body.params["reason"] == "required"

    with pytest.raises(CodeError) as invalid:
        service.import_document(document_for(), new_id="Bad_ID")
    assert invalid.value.body.code == "profile.id_invalid"
    assert invalid.value.body.params["id"] == "Bad_ID"
    assert store.list() == []


def test_import_warns_when_library_and_image_are_missing(tmp_path: Path) -> None:
    service, _store, _settings, _library, _library_id = make_service(tmp_path)

    foreign = document_for(
        profile=ProfileRequest(id="foreign", title="Чужая", image="opencode"),
        library=ProfileLibraryRef(id="lib-deadbeef", name="Чужая библиотека"),
    )
    result = service.import_document(foreign)

    assert [item.code for item in result.warnings] == ["profile.import.library_missing"]
    assert result.warnings[0].params == {"name": "Чужая библиотека"}
    assert result.view.profile.library is None
    assert result.view.profile.image == "opencode"

    missing_image = document_for(
        profile=ProfileRequest(id="no-image", title="Без образа", image="no-such-image"),
        library=ProfileLibraryRef(id=_library_id or "", name="Тест"),
    )
    image_result = service.import_document(missing_image)
    assert [item.code for item in image_result.warnings] == ["profile.import.image_missing"]
    assert image_result.warnings[0].params == {"name": "no-such-image"}
    assert image_result.view.profile.library == _library_id

    both = service.import_document(
        document_for(
            profile=ProfileRequest(id="both", title="Оба", image="no-such-image"),
            library=ProfileLibraryRef(id="lib-deadbeef", name="Чужая библиотека"),
        )
    )
    assert [item.code for item in both.warnings] == [
        "profile.import.library_missing",
        "profile.import.image_missing",
    ]


def test_import_never_accepts_password_from_file(tmp_path: Path) -> None:
    service, store, settings, _library, _library_id = make_service(tmp_path)
    # Даже когда файл профиля — место хранения пароля, пароль из файла экспорта
    # не принимается
    settings.update(lambda data: setattr(data, "server_password_store", "file"))
    profile = ProfileRequest(
        id="with-password",
        title="С паролем",
        image="opencode",
        server=ProfileServer(port=4096, password=MARKER),
    )
    assert profile.server.password == MARKER
    document = document_for(profile=profile)
    assert document.profile.server.password == MARKER

    result = service.import_document(document)

    assert result.view.profile.id == "with-password"
    stored = store.get("with-password")
    assert stored is not None
    assert stored.server.password is None
    profile_file = tmp_path / "data" / "profiles" / "with-password.yaml"
    assert MARKER not in profile_file.read_text(encoding="utf-8")
    with pytest.raises(CodeError) as missing:
        service.show_password("with-password")
    assert missing.value.body.code == "profile.password_missing"
    info = service.ensure_password("with-password")
    assert info.generated is True
    assert service.show_password("with-password").value != MARKER


def test_import_without_library_warns_and_keeps_profile(tmp_path: Path) -> None:
    service, _store, _settings, _library, _library_id = make_service(tmp_path, with_library=False)

    result = service.import_document(
        document_for(
            profile=ProfileRequest(id="first", title="Первый", image="opencode"),
            library=ProfileLibraryRef(id="lib-deadbeef", name="Чужая"),
        )
    )

    assert result.view.profile.id == "first"
    assert result.view.profile.library is None
    assert [item.code for item in result.warnings] == ["profile.import.library_missing"]
