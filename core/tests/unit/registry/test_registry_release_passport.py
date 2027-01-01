"""Паспорт выпуска из образа библиотеки и импорт образа по паспорту (T-3.1.6)."""

from __future__ import annotations

import json
import shutil
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, cast

import pytest

from sbx_studio.launch import plan
from sbx_studio.library.models import Image
from sbx_studio.library.service import Library, LibraryService
from sbx_studio.library.validate import validate_document, validate_library
from sbx_studio.library.yaml_io import new_map
from sbx_studio.profiles.models import ProfileRequest
from sbx_studio.profiles.service import ProfileService
from sbx_studio.profiles.store import ProfileStore
from sbx_studio.registry.oci_passport import ReleasePassport
from sbx_studio.registry.release import (
    IMAGE_SCHEMA_VERSION,
    ensure_image_from_passport,
    image_document_from_passport,
    manifest_json_for_passport,
    network_allow_for_image,
    release_passport_for_image,
)
from sbx_studio.shared.problems import CodeError
from sbx_studio.store.settings import SettingsStore

REPO_ROOT = Path(__file__).resolve().parents[4]
DEMO_LIBRARY = REPO_ROOT / "fixtures" / "demo-library"

SECRET_VALUE = "secret-value-MARKER-1234567890abcdef"
EXPECTED_SHELL_HOSTS = [
    "*.opencode.demo:443",
    "cache.demo:8080",
    "models.demo:443",
    "opencode.demo:443",
]
EXPECTED_PROVIDER_HOSTS = ["*.demo-cloud.test:443", "gateway.demo-cloud.test:8443"]


def _demo_service(tmp_path: Path) -> LibraryService:
    """Библиотека — копия фикстур `fixtures/demo-library` (образы, группы, провайдер)."""
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    target = tmp_path / "demo-library"
    shutil.copytree(DEMO_LIBRARY, target)
    service.attach_library(target, "Demo")
    return service


def _fresh_service(tmp_path: Path) -> LibraryService:
    """Пустая библиотека со стартовым набором (группа и образ opencode)."""
    settings = SettingsStore(tmp_path / "settings.json")
    service = LibraryService(settings)
    service.create_library(tmp_path / "fresh", "Fresh")
    return service


def _write_image(bound: Library, name: str, **fields: Any) -> None:
    document: dict[str, Any] = {
        "schema": 1,
        "title": f"Image {name}",
        "version": "1.0.0",
        "agent": {"kind": "shell"},
        "network": {"groups": []},
    }
    document.update(fields)
    bound.write_document("image", name, document, None)


def test_passport_for_shell_image_uses_group_hosts_and_defaults(tmp_path: Path) -> None:
    service = _demo_service(tmp_path)
    bound = service.current()

    passport = release_passport_for_image(
        bound,
        "demo-shell",
        sbx_version="v0.56.0",
        size=123,
        sha256="a" * 64,
    )

    assert passport.schema == 2
    assert passport.image == "demo-shell"
    assert passport.version == "1.0.0"
    assert passport.title == "Демо: только оболочка"
    assert passport.agent_kind == "shell"
    assert passport.agent_release is None
    assert passport.server_port == 4096
    assert passport.network_allow == EXPECTED_SHELL_HOSTS
    assert passport.env == []
    assert passport.provider is None
    assert passport.certificates == []
    assert passport.sbx_version == "v0.56.0"
    assert passport.library_schema == 1
    assert passport.size == 123
    assert passport.sha256 == "a" * 64
    assert passport.created_at is not None and passport.created_at.endswith("Z")
    moment = datetime.fromisoformat(passport.created_at.replace("Z", "+00:00"))
    assert moment.tzinfo is not None and moment.utcoffset() == UTC.utcoffset(moment)
    assert ReleasePassport.model_validate(passport.model_dump(by_alias=True)) == passport


def test_passport_for_opencode_tools_version_override_and_provider_group(tmp_path: Path) -> None:
    service = _demo_service(tmp_path)
    bound = service.current()

    tools = release_passport_for_image(
        bound,
        "demo-agent-tools",
        version="1.1.0",
        library_schema=2,
    )
    assert tools.image == "demo-agent-tools"
    assert tools.version == "1.1.0"
    assert tools.title == "Демо: агент с инструментами"
    assert tools.agent_kind == "opencode"
    assert tools.server_port == 4096
    assert tools.network_allow == sorted(set(tools.network_allow))
    for host in ("git-demo.test:443", "pypi.demo:443", "*.opencode.demo:443", "*.nuget.org:443"):
        assert host in tools.network_allow
    assert tools.library_schema == 2

    provider = release_passport_for_image(bound, "demo-provider-cert")
    assert provider.provider == "demo-cloud"
    assert provider.certificates == ["demo-ca"]
    assert provider.agent_kind == "opencode"
    assert provider.network_allow == EXPECTED_PROVIDER_HOSTS

    # Провайдер образа добавляет свои группы хостов через общий сборщик.
    _write_image(
        bound,
        "provider-group",
        title="Provider group",
        network={"groups": ["opencode"]},
        provider="demo-cloud",
    )
    combined = release_passport_for_image(bound, "provider-group")
    expected = sorted(set(EXPECTED_SHELL_HOSTS) | set(EXPECTED_PROVIDER_HOSTS))
    assert combined.network_allow == expected
    assert combined.network_allow == network_allow_for_image(
        bound, cast(Image, bound.read_document("image", "provider-group").model)
    )


def test_passport_env_lists_names_only_and_manifest_has_no_secret_values(tmp_path: Path) -> None:
    service = _demo_service(tmp_path)
    bound = service.current()
    _write_image(
        bound,
        "env-demo",
        title="Env demo",
        version="2.0.0",
        network={"groups": ["opencode"]},
        env={"MY_TOKEN": SECRET_VALUE, "DOTNET_CLI_TELEMETRY_OPTOUT": "1"},
        server={"autostart": False, "port": 8080},
    )

    passport = release_passport_for_image(bound, "env-demo", size=10, sha256="b" * 64)
    manifest = manifest_json_for_passport(passport)

    assert passport.env == ["DOTNET_CLI_TELEMETRY_OPTOUT", "MY_TOKEN"]
    assert passport.server_port == 8080
    assert manifest == passport.model_dump(by_alias=True)
    assert manifest["schema"] == 2
    assert manifest["agentKind"] == "shell"
    assert manifest["serverPort"] == 8080
    assert manifest["networkAllow"] == EXPECTED_SHELL_HOSTS
    assert manifest["env"] == ["DOTNET_CLI_TELEMETRY_OPTOUT", "MY_TOKEN"]
    assert manifest["librarySchema"] == 1
    assert manifest["createdAt"] == passport.created_at
    assert manifest["size"] == 10 and manifest["sha256"] == "b" * 64
    assert manifest["providers"] == []
    assert manifest["certificatePems"] == []
    assert manifest["resources"] is None
    assert manifest["volumes"] == []
    assert set(manifest) == {
        "schema",
        "image",
        "version",
        "title",
        "agentKind",
        "agentRelease",
        "serverPort",
        "networkAllow",
        "env",
        "provider",
        "certificates",
        "sbxVersion",
        "librarySchema",
        "createdAt",
        "size",
        "sha256",
        "providers",
        "certificatePems",
        "resources",
        "volumes",
    }
    text = json.dumps(manifest, ensure_ascii=False)
    assert SECRET_VALUE not in text
    assert SECRET_VALUE not in passport.model_dump_json()


def test_passport_agent_release_and_unknown_image_errors(tmp_path: Path) -> None:
    service = _demo_service(tmp_path)
    bound = service.current()
    _write_image(
        bound,
        "release-demo",
        agent={"kind": "opencode", "release": "2.5.0"},
    )

    passport = release_passport_for_image(bound, "release-demo")
    assert passport.agent_kind == "opencode"
    assert passport.agent_release == "2.5.0"

    for name in ("ghost", "Bad_Name"):
        with pytest.raises(CodeError) as caught:
            release_passport_for_image(bound, name)
        assert caught.value.body.code == "render.image_not_found"
        assert caught.value.body.params["name"] == name


def test_image_document_transfers_provider_and_certificates_for_schema2(tmp_path: Path) -> None:
    service = _demo_service(tmp_path)
    bound = service.current()
    passport = release_passport_for_image(bound, "demo-provider-cert")
    assert passport.provider == "demo-cloud" and passport.certificates == ["demo-ca"]

    document = image_document_from_passport(passport)

    assert document["schema"] == IMAGE_SCHEMA_VERSION == 1
    assert document["title"] == passport.title
    assert document["version"] == passport.version
    assert document["agent"] == {"kind": "opencode"}
    assert document["network"] == {"allow": EXPECTED_PROVIDER_HOSTS}
    assert document["server"] == {"port": 4096}
    assert document["provider"] == "demo-cloud"
    assert document["certificates"] == ["demo-ca"]
    assert "env" not in document
    assert "resources" not in document
    assert validate_document("image", "demo-provider-cert", new_map(document)) == []
    model = Image.model_validate(document)
    assert model.provider == "demo-cloud" and model.certificates == ["demo-ca"] and model.env == {}


def test_image_document_filtering_covered_hosts_and_optional_parts() -> None:
    covered = ReleasePassport(
        image="covered",
        version="1.0.0",
        title="Covered",
        agent_kind="shell",
        network_allow=[
            "api.example.test:443",
            "*.example.test:443",
            "api.example.test:443",
        ],
        server_port=None,
        env=["API_KEY", "EMPTY"],
    )
    document = image_document_from_passport(covered)
    assert document["network"] == {"allow": ["*.example.test:443"]}
    assert "server" not in document
    assert "env" not in document
    assert validate_document("image", "covered", new_map(document)) == []
    assert Image.model_validate(document).server.port == 4096

    minimal = ReleasePassport(
        image="minimal",
        version="1.0.0",
        title="",
        agent_kind="shell",
        server_port=None,
    )
    minimal_document = image_document_from_passport(minimal)
    assert minimal_document["title"] == "minimal"
    assert "network" not in minimal_document
    assert validate_document("image", "minimal", new_map(minimal_document)) == []

    released = ReleasePassport(
        image="released",
        version="1.0.0",
        title="Released",
        agent_kind="opencode",
        agent_release="2.5.0",
        server_port=8080,
    )
    assert image_document_from_passport(released)["agent"] == {
        "kind": "opencode",
        "release": "2.5.0",
    }
    assert image_document_from_passport(released)["server"] == {"port": 8080}

    shell_with_release = ReleasePassport(
        image="shell-release",
        version="1.0.0",
        title="Shell",
        agent_kind="shell",
        agent_release="unused",
    )
    assert image_document_from_passport(shell_with_release)["agent"] == {"kind": "shell"}


def test_image_document_invalid_passport_is_coded_validation_error() -> None:
    bad_version = ReleasePassport(
        image="bad",
        version="1.0",
        title="Bad",
        agent_kind="shell",
    )
    with pytest.raises(CodeError) as caught:
        image_document_from_passport(bad_version)
    assert caught.value.body.code == "library.validation_failed"
    assert caught.value.body.params["file"] == "images/bad.yaml"
    assert any(issue.code == "schema.field_invalid" for issue in caught.value.body.details)

    bad_agent = ReleasePassport(
        image="bad-agent",
        version="1.0.0",
        title="Bad agent",
        agent_kind="",
    )
    with pytest.raises(CodeError) as agent_error:
        image_document_from_passport(bad_agent)
    assert agent_error.value.body.code == "library.validation_failed"

    bad_host = ReleasePassport(
        image="bad-host",
        version="1.0.0",
        title="Bad host",
        agent_kind="shell",
        network_allow=["https://example.test"],
    )
    with pytest.raises(CodeError) as host_error:
        image_document_from_passport(bad_host)
    assert host_error.value.body.code == "library.validation_failed"
    assert any(issue.code == "host.scheme" for issue in host_error.value.body.details)


def test_ensure_image_from_passport_creates_once_and_keeps_existing(tmp_path: Path) -> None:
    source = _demo_service(tmp_path / "source")
    passport = release_passport_for_image(source.current(), "demo-agent-tools")
    service = _fresh_service(tmp_path / "target")
    bound = service.current()

    image_id, created = ensure_image_from_passport(bound, passport)
    assert (image_id, created) == ("demo-agent-tools", True)
    path = bound.root / "images" / "demo-agent-tools.yaml"
    assert path.is_file()
    saved = bound.read_document("image", "demo-agent-tools")
    model = cast(Image, saved.model)
    assert model.title == passport.title
    assert model.version == passport.version
    assert model.agent.kind == "opencode"
    assert model.network.allow == image_document_from_passport(passport)["network"]["allow"]
    assert model.provider is None and model.certificates == []
    result = validate_library(bound.root)
    assert result.ok, result.issues
    first_bytes = path.read_bytes()

    assert ensure_image_from_passport(bound, passport) == ("demo-agent-tools", False)
    assert path.read_bytes() == first_bytes

    # Существующий образ с другим содержанием не затирается.
    changed = saved.document_json()
    changed["title"] = "Изменённый образ"
    bound.write_document("image", "demo-agent-tools", changed, saved.hash)
    changed_bytes = path.read_bytes()
    other = passport.model_copy(update={"title": "Другое название"})
    assert ensure_image_from_passport(bound, other) == ("demo-agent-tools", False)
    assert path.read_bytes() == changed_bytes
    assert cast(Image, bound.read_document("image", "demo-agent-tools").model).title == (
        "Изменённый образ"
    )

    # Стартовый opencode уже есть — тоже не перезаписываем.
    starter = bound.read_document("image", "opencode")
    starter_bytes = (bound.root / "images" / "opencode.yaml").read_bytes()
    incoming = ReleasePassport(
        image="opencode",
        version="9.9.9",
        title="Чужой OpenCode",
        agent_kind="opencode",
    )
    assert ensure_image_from_passport(bound, incoming) == ("opencode", False)
    assert (bound.root / "images" / "opencode.yaml").read_bytes() == starter_bytes
    assert cast(Image, starter.model).version == "0.1.0"


def test_ensure_image_from_passport_keeps_broken_existing_file(tmp_path: Path) -> None:
    service = _fresh_service(tmp_path)
    bound = service.current()
    broken = bound.root / "images" / "broken.yaml"
    broken.write_text("schema: 1\n  bad: [\n", encoding="utf-8")

    passport = ReleasePassport(
        image="broken",
        version="1.0.0",
        title="Broken",
        agent_kind="shell",
    )
    assert ensure_image_from_passport(bound, passport) == ("broken", False)
    assert broken.read_text(encoding="utf-8") == "schema: 1\n  bad: [\n"


def test_ensure_image_from_passport_invalid_input_is_coded_error(tmp_path: Path) -> None:
    service = _fresh_service(tmp_path)
    bound = service.current()
    bad_version = ReleasePassport(
        image="bad",
        version="1.0",
        title="Bad",
        agent_kind="shell",
    )
    with pytest.raises(CodeError) as caught:
        ensure_image_from_passport(bound, bad_version)
    assert caught.value.body.code == "library.validation_failed"
    assert not (bound.root / "images" / "bad.yaml").exists()

    bad_name = ReleasePassport(
        image="Bad_Name",
        version="1.0.0",
        title="Bad name",
        agent_kind="shell",
    )
    with pytest.raises(CodeError) as name_error:
        ensure_image_from_passport(bound, bad_name)
    assert name_error.value.body.code == "image.name_invalid"
    assert not (bound.root / "images" / "Bad_Name.yaml").exists()


def test_ensure_image_from_passport_concurrent_calls_create_once(tmp_path: Path) -> None:
    service = _fresh_service(tmp_path)
    bound = service.current()
    passport = ReleasePassport(
        image="parallel",
        version="1.0.0",
        title="Parallel",
        agent_kind="shell",
        network_allow=["api.example.test:443"],
    )
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(
            pool.map(lambda _item: ensure_image_from_passport(bound, passport), range(4))
        )
    assert sorted(created for _name, created in results) == [False, False, False, True]
    assert all(name == "parallel" for name, _created in results)


def test_imported_image_allows_profile_creation_and_launch_plan(tmp_path: Path) -> None:
    source = _demo_service(tmp_path / "source")
    service = _fresh_service(tmp_path / "target")
    bound = service.current()
    port_passport = ReleasePassport(
        image="custom-port",
        version="1.2.3",
        title="Custom port",
        agent_kind="opencode",
        agent_release="2.5.0",
        server_port=8080,
        network_allow=["api.example.test:443"],
    )
    assert ensure_image_from_passport(
        bound, release_passport_for_image(source.current(), "demo-shell")
    ) == ("demo-shell", True)
    assert ensure_image_from_passport(bound, port_passport) == ("custom-port", True)

    profiles = ProfileService(
        ProfileStore(tmp_path / "data"), SettingsStore(tmp_path / "settings.json"), library=service
    )
    view = profiles.create(
        ProfileRequest(
            id="imported-run",
            title="Импортированный запуск",
            image="demo-shell",
            library=service.current().id,
        )
    )
    assert view.profile.image == "demo-shell"
    assert view.profile.library == service.current().id
    assert view.profile.server.port is None
    shell_image = cast(Image, bound.read_document("image", "demo-shell").model)
    assert plan.server_sandbox_port(view.profile, shell_image) == 4096
    custom_image = cast(Image, bound.read_document("image", "custom-port").model)
    custom_view = profiles.create(
        ProfileRequest(
            id="custom-run",
            image="custom-port",
            library=service.current().id,
        )
    )
    assert plan.server_sandbox_port(custom_view.profile, custom_image) == 8080
    assert validate_library(bound.root).ok
